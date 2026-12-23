// Storage on the network (SMB) and on the internet (WebDAV/Nextcloud, SFTP, S3), read with rclone in a small
// container: one way for all of them, the same on Linux and Windows. It only answers this computer, with a
// password made for this run, and it keeps the sign-ins in memory only.
import * as crypto from 'node:crypto';
import { docker } from './docker';
import { NetError, resolveHost } from './network';

export const RCLONE_IMAGE = 'docker.io/rclone/rclone:1.76.1';
const NAME = 'photodrives-storage';
const IDLE_MS = 10 * 60_000;

export type Kind = 'smb' | 'webdav' | 'sftp' | 's3';
/** A place the user connected to. Its password is in the secret store. */
export interface Place {
  id: string; kind: Kind; name: string;
  /** host for smb and sftp, web address for webdav and s3 */
  address: string; user: string;
  port?: number; vendor?: string; region?: string; bucket?: string;
  /** what the SFTP server identified itself with the first time: later it has to be the same one */
  hostKeys?: string;
}
export interface RemoteEntry { Name: string; Size: number; ModTime: string; IsDir: boolean }

const isPrivate = (host: string) => !host.includes('.') || /\.(local|lan|home|internal)$/i.test(host)
  || /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);

/** A web address typed by the user. Without encryption only inside the home: the password would be readable on the way. */
export function webAddress(text: string): URL {
  let u: URL;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text.trim()) ? text.trim() : `https://${text.trim()}`); }
  catch { throw new NetError('ADDRESS', 'That address is not valid. Try something like https://cloud.example.com.'); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new NetError('ADDRESS', 'The address has to start with https://.');
  if (u.protocol === 'http:' && !isPrivate(u.hostname)) throw new NetError('ADDRESS', 'Use an address that starts with https://. With http:// others could read your password on the way.');
  u.username = u.password = u.search = u.hash = '';
  return u;
}

/** Nextcloud and ownCloud are recognised by their address alone; anything else is taken as the WebDAV folder itself. */
export async function findWebdav(text: string, get: typeof fetch = fetch): Promise<{ address: string; vendor: string }> {
  const u = webAddress(text);
  if (/\/(remote|public)\.php\//.test(u.pathname)) return { address: u.href, vendor: 'nextcloud' };
  const base = u.pathname.replace(/\/(index\.php|apps|login|settings)(\/.*)?$/, '').replace(/\/+$/, '');
  try {
    const r = await get(`${u.origin}${base}/status.php`, { signal: AbortSignal.timeout(8000) });
    const s: any = await r.json();
    if (s?.installed !== undefined) return { address: `${u.origin}${base}/remote.php/webdav/`, vendor: /owncloud/i.test(s.productname || '') ? 'owncloud' : 'nextcloud' };
  } catch { /* some other server */ }
  return { address: u.href, vendor: 'other' };
}

/** sftp://user@host:port, user@host, host:port or just host. */
export function sftpAddress(text: string): { address: string; port: number; user: string } {
  const m = /^(?:s?ftp:\/\/|ssh:\/\/)?(?:([^@/\s]+)@)?([A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?)(?::(\d{1,5}))?\/?$/i.exec(text.trim());
  const port = Number(m?.[3] || 22);
  if (!m || !port || port > 65535) throw new NetError('ADDRESS', 'That address is not valid. Try something like files.example.com or files.example.com:22.');
  return { address: m[2], port, user: m[1] || '' };
}

/** What went wrong, as something to act on. */
export function storageError(raw: string, p: Pick<Place, 'kind' | 'name' | 'user' | 'vendor'>): NetError {
  if (/host key mismatch|knownhosts|key is unknown|host key/i.test(raw)) return new NetError('OTHER', `${p.name} does not identify itself the way it did before. If you did not change the server, someone may be in between. To accept it, remove this storage and connect again.`);
  if (/logon is invalid|logon_failure|unable to authenticate|401 unauthorized|InvalidAccessKeyId|SignatureDoesNotMatch|account.*(locked|disabled)/i.test(raw)
    || (p.kind === 'smb' && /permission denied|access.{0,3}denied/i.test(raw))) {
    if (p.kind === 'smb' && !p.user) return new NetError('AUTH', `${p.name} asks for a user name and password.`);
    return new NetError('AUTH', p.vendor === 'nextcloud' ? 'Wrong user name or password. If your account uses two-step sign-in, make an app password in Nextcloud under Settings, Security.' : 'Wrong user name or password.');
  }
  if (/permission denied|access.{0,3}denied|403 forbidden/i.test(raw)) return new NetError('READONLY', `${p.name} does not allow that.`);
  if (/not found|no such file|does not exist|NoSuchBucket/i.test(raw) && !/no such host/i.test(raw)) return new NetError('NOSHARE', 'That folder is not there any more.');
  if (/x509|certificate|tls:/i.test(raw)) return new NetError('OTHER', `The secure connection to ${p.name} could not be checked, so nothing was sent.`);
  if (/no such host|connection refused|i\/o timeout|no route|unreachable|timed? ?out|deadline|EOF|connection reset/i.test(raw)) return new NetError('OFFLINE', `${p.name} does not answer. Check the address, and that it is switched on.`);
  return new NetError('OTHER', `${p.name} could not be opened.`);
}

const encodePath = (p: string) => p.split('/').map(encodeURIComponent).join('/');

export class Storage {
  private running: Promise<{ url: string; auth: string }> | null = null;
  private remotes = new Map<string, Promise<string>>(); // settings -> name in rclone
  private idle: NodeJS.Timeout | null = null;
  private busy = 0;

  /** `status` hears about the one-time download. */
  constructor(private status: (m: string) => void = () => undefined, private image = RCLONE_IMAGE) {}

  private async start() {
    const have = await docker(['image', 'inspect', '--format', 'ok', this.image]).then(() => true, () => false);
    if (!have) {
      this.status('Getting ready. This is only needed the first time…');
      await docker(['pull', '-q', this.image], { timeoutMs: 900_000 }).catch(() => { throw new Error('A small helper could not be downloaded. Check your internet connection and try again.'); });
    }
    await docker(['rm', '-f', NAME]).catch(() => undefined); // left behind by a crash
    const pass = crypto.randomBytes(24).toString('hex');
    // the password goes in through stdin, so it never shows in a list of processes or in Docker's settings
    await docker(['run', '-d', '--rm', '--name', NAME, '--label', 'app=photo-drives', '-p', '127.0.0.1::5572', '--read-only', '--tmpfs', '/config', '--tmpfs', '/tmp',
      '--entrypoint', 'sh', this.image, '-c',
      'while [ ! -s /tmp/p ]; do sleep 0.1; done; RCLONE_RC_USER=app RCLONE_RC_PASS=$(cat /tmp/p) exec rclone rcd --config /config/rclone.conf --cache-dir /tmp --rc-addr :5572 --rc-serve --contimeout 10s --timeout 60s --retries 1 --low-level-retries 2']);
    await docker(['exec', '-i', NAME, 'sh', '-c', 'umask 077; cat > /tmp/q; mv /tmp/q /tmp/p'], { input: pass });
    const port = /:(\d+)\s*$/m.exec(await docker(['port', NAME, '5572/tcp']))?.[1];
    const at = { url: `http://127.0.0.1:${port}`, auth: 'Basic ' + Buffer.from(`app:${pass}`).toString('base64') };
    for (let i = 0; i < 60; i++) {
      const ok = await fetch(`${at.url}/rc/noop`, { method: 'POST', headers: { Authorization: at.auth }, signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
      if (ok) return at;
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error('The helper that reads other storage did not start. Try again.');
  }

  private async use<T>(fn: (at: { url: string; auth: string }) => Promise<T>): Promise<T> {
    this.busy++;
    if (this.idle) clearTimeout(this.idle);
    try {
      for (let again = false; ; again = true) {
        if (!this.running) { this.remotes.clear(); this.running = this.start(); this.running.catch(() => { this.running = null; }); }
        const at = await this.running;
        try { return await fn(at); }
        catch (e: any) { // the container is gone, for example because Docker was restarted
          if (again || !(e instanceof TypeError)) throw e;
          this.running = null;
        }
      }
    } finally {
      this.busy--;
      if (!this.busy) { this.idle = setTimeout(() => { if (!this.busy) void this.stop(); }, IDLE_MS); this.idle.unref(); }
    }
  }

  private async rc(at: { url: string; auth: string }, command: string, body: unknown, p: Place, signal?: AbortSignal): Promise<any> {
    const limit = AbortSignal.timeout(120_000);
    const r = await fetch(`${at.url}/${command}`, { method: 'POST', body: JSON.stringify(body), headers: { Authorization: at.auth, 'Content-Type': 'application/json' }, signal: signal ? AbortSignal.any([limit, signal]) : limit });
    const text = await r.text();
    let j: any = {};
    try { j = JSON.parse(text); } catch { /* the status says it */ }
    if (!r.ok) throw storageError(String(j.error || r.statusText), p);
    return j;
  }

  /** The place's name in rclone, which learns about it the first time. */
  private async remote(at: { url: string; auth: string }, p: Place, password: string): Promise<string> {
    const parameters: Record<string, string> = p.kind === 'smb' ? { host: (await resolveHost(p.address)) || '', user: p.user || 'guest', pass: password }
      : p.kind === 'sftp' ? { host: p.address, port: String(p.port || 22), user: p.user, pass: password, ...(p.hostKeys ? { host_keys: p.hostKeys } : { pin_host_key: 'true' }), disable_hashcheck: 'true', shell_type: 'none' }
      : p.kind === 'webdav' ? { url: p.address, vendor: p.vendor || 'other', user: p.user, pass: password }
      : { provider: 'Other', endpoint: p.address, access_key_id: p.user, secret_access_key: password, region: p.region || '' };
    if (p.kind === 'smb' && !parameters.host) throw storageError('no such host', p);
    const key = JSON.stringify([p.id, p.kind, parameters]);
    let made = this.remotes.get(key);
    if (!made) {
      const name = 'r' + crypto.createHash('sha256').update(key).digest('hex').slice(0, 16);
      made = this.rc(at, 'config/create', { name, type: p.kind, parameters, opt: { obscure: true, nonInteractive: true } }, p).then(() => name);
      this.remotes.set(key, made);
      made.catch(() => this.remotes.delete(key));
    }
    return made;
  }

  private full = (p: Place, file: string) => [p.bucket, file].filter(Boolean).join('/');

  list(p: Place, password: string, dir: string, signal?: AbortSignal): Promise<RemoteEntry[]> {
    return this.use(async (at) => (await this.rc(at, 'operations/list', { fs: `${await this.remote(at, p, password)}:`, remote: this.full(p, dir), opt: { noMimeType: true } }, p, signal)).list || []);
  }
  stat(p: Place, password: string, file: string): Promise<RemoteEntry | null> {
    return this.use(async (at) => (await this.rc(at, 'operations/stat', { fs: `${await this.remote(at, p, password)}:`, remote: this.full(p, file) }, p)).item || null);
  }
  remove(p: Place, password: string, file: string): Promise<void> {
    return this.use(async (at) => { await this.rc(at, 'operations/deletefile', { fs: `${await this.remote(at, p, password)}:`, remote: this.full(p, file) }, p); });
  }
  /** The file's content, or its first `bytes`. */
  read(p: Place, password: string, file: string, bytes?: number, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    return this.use(async (at) => {
      const r = await fetch(`${at.url}/%5B${await this.remote(at, p, password)}:%5D/${encodePath(this.full(p, file))}`, { headers: { Authorization: at.auth, ...(bytes ? { Range: `bytes=0-${bytes - 1}` } : {}) }, signal });
      if (!r.ok || !r.body) throw storageError(await r.text().catch(() => r.statusText), p);
      return r.body as any;
    });
  }
  /** What an SFTP server identified itself with. */
  hostKeys(p: Place, password: string): Promise<string | undefined> {
    return this.use(async (at) => (await this.rc(at, 'config/get', { name: await this.remote(at, p, password) }, p)).host_keys);
  }

  async stop() {
    if (this.idle) clearTimeout(this.idle);
    if (!this.running) return;
    this.running = null;
    await docker(['rm', '-f', NAME], { timeoutMs: 30_000 }).catch(() => undefined);
  }
}
