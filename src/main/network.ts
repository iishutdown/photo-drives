// Network drives: a USB drive plugged into the router (Freebox) or any other Windows/SMB share.
// Docker itself mounts the share (a "local" volume of type cifs), so no administrator password and
// no extra software are needed, and it works the same with Docker Desktop on Windows.
// Nothing here ever deletes a Docker volume: a volume is only a saved address, but its content is the drive.
import { spawn } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as dns from 'node:dns/promises';
import * as net from 'node:net';
import * as os from 'node:os';
import type { DetectedDrive } from './drives';
import { docker } from './docker';
import { engineSh, ensureEngine } from './engine';

const SMB_PORT = 445;
const HELPER_IMAGE = 'docker.io/valkey/valkey:9.1.0'; // already part of every drive's stack; has a shell

export interface ShareAddress { host: string; share: string; path: string; user: string }

export interface NetworkDrive extends ShareAddress {
  id: string;
  /** what was found on it the last time it was reached */
  layout: DetectedDrive['layout'];
  sizeBytes: number;
  freeBytes: number | null;
}

export type NetCode = 'AUTH' | 'NOSHARE' | 'OFFLINE' | 'PROTOCOL' | 'READONLY' | 'ADDRESS' | 'NOLIST' | 'OTHER';
export class NetError extends Error { constructor(public code: NetCode, message: string) { super(message); } }

// ---------------- addresses ----------------
/** Understands \\host\share\folder, smb://user@host/share/folder, //host/share, host/share and just host. */
export function parseAddress(text: string): ShareAddress {
  let s = text.trim();
  const isUrl = /^(smb|cifs):\/\//i.test(s);
  const isWeb = /^https?:\/\//i.test(s);
  s = s.replace(/^[a-z]+:\/\//i, '').replace(/\\/g, '/').replace(/^\/+/, '');
  let [authority, ...rest] = s.split('/').filter((x) => x !== '');
  if (isWeb) rest = []; // the router's web page: only its name is useful
  let user = '';
  const at = (authority || '').lastIndexOf('@');
  if (at >= 0) { user = authority.slice(0, at).replace(/:.*$/, ''); authority = authority.slice(at + 1); }
  const host = (authority || '').replace(/:\d+$/, '');
  if (isUrl) { try { rest = rest.map(decodeURIComponent); user = decodeURIComponent(user); } catch { /* not encoded */ } }
  if (!/^[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?$/.test(host)) throw new NetError('ADDRESS', 'That address is not valid. Try something like 192.168.1.254 or \\\\192.168.1.254\\USB.');
  if (rest.some((p) => p === '..' || p === '.' || /[\x00-\x1f/\\]/.test(p))) throw new NetError('ADDRESS', 'That folder name is not valid.');
  return { host, share: rest[0] || '', path: rest.slice(1).join('/'), user };
}

export const showAddress = (a: ShareAddress) => `\\\\${[a.host, a.share, ...a.path.split('/')].filter(Boolean).join('\\')}`;
export const sameShare = (a: ShareAddress, b: ShareAddress) => showAddress(a).toLowerCase() === showAddress(b).toLowerCase();

function reach(ip: string, timeoutMs: number, port = SMB_PORT): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ host: ip, port });
    const end = (ok: boolean) => { s.destroy(); resolve(ok); };
    s.setTimeout(timeoutMs, () => end(false));
    s.once('connect', () => end(true));
    s.once('error', () => end(false));
  });
}

/** The address of the host that really answers file sharing (a router can have several). */
export async function resolveHost(host: string, timeoutMs = 2500): Promise<string | null> {
  const names = net.isIP(host) || host.includes('.') ? [host] : [host, `${host}.local`];
  for (const n of names) {
    const found = await dns.lookup(n, { all: true }).catch(() => []);
    for (const a of found.sort((x, y) => x.family - y.family)) if (await reach(a.address, timeoutMs)) return a.address;
  }
  return null;
}

// ---------------- mounting through Docker ----------------
/** Docker volume options for a folder of the share. A comma in a password is written twice (kernel rule). */
export function mountOptions(a: ShareAddress, password: string, ip: string, sub = '', ids: { uid?: number; gid?: number } = {}) {
  const esc = (s: string) => s.replace(/,/g, ',,');
  const o = [`addr=${ip}`];
  if (a.user) o.push(`username=${esc(a.user)}`, `password=${esc(password)}`); else o.push('guest');
  if (ids.uid !== undefined) o.push(`uid=${ids.uid}`, `gid=${ids.gid}`);
  o.push('file_mode=0644', 'dir_mode=0755', 'iocharset=utf8', 'mapposix', 'noperm');
  const device = '//' + [a.host, a.share, ...a.path.split('/'), ...(sub === '.' ? [] : sub.split('/'))].filter(Boolean).join('/');
  return { device, o: o.join(',') };
}

async function ensureVolume(a: ShareAddress, password: string, ip: string, sub = ''): Promise<string> {
  if (/[\x00-\x1f]/.test(a.user + password)) throw new NetError('AUTH', 'The user name or password has a character that is not allowed.');
  const { device, o } = mountOptions(a, password, ip, sub, { uid: process.getuid?.(), gid: process.getgid?.() });
  // named after its settings, so a new password or address makes a new volume instead of touching the old one
  const name = 'photodrives-net-' + crypto.createHash('sha256').update(device + '\n' + o).digest('hex').slice(0, 16);
  await docker(['volume', 'create', '--driver', 'local', '--label', 'app=photo-drives',
    '--opt', 'type=cifs', '--opt', `device=${device}`, '--opt', `o=${o}`, name], { timeoutMs: 30_000 });
  return name;
}

/** Turns Docker's mount error into something to act on. Never includes the raw text: it can contain the password. */
export function mountError(raw: string, a: ShareAddress): NetError {
  const why = raw.slice(Math.max(0, raw.lastIndexOf('noperm'))); // only what follows the mount options
  if (/permission denied|key has expired|key was rejected|required key/i.test(why)) {
    return new NetError('AUTH', a.user ? 'Wrong user name or password for this network drive.' : 'This network drive asks for a user name and password.');
  }
  if (/no such file|no such device or address/i.test(why)) return new NetError('NOSHARE', `"${a.share}${a.path ? '/' + a.path : ''}" was not found on ${a.host}. Is the drive plugged into it?`);
  if (/host is down|no route|unreachable|timed out|took too long|refused|in progress/i.test(why)) return new NetError('OFFLINE', `${a.host} does not answer. Check that it is on and that this computer is on the same network.`);
  if (/not supported|invalid argument/i.test(why)) return new NetError('PROTOCOL', `${a.host} only offers a file sharing version this computer refuses. Turn on SMBv2/SMBv3 in its settings.`);
  return new NetError('OTHER', 'The network drive could not be opened.');
}

async function inShare(volume: string, a: ShareAddress, script: string, args: string[] = [], input?: string): Promise<string> {
  const user = process.getuid ? ['--user', `${process.getuid()}:${process.getgid!()}`] : [];
  try {
    return await docker(['run', '--rm', '-i', '--network', 'none', ...user, '-v', `${volume}:/d`, '--entrypoint', 'sh', HELPER_IMAGE, '-c', script, 'sh', ...args], { timeoutMs: 180_000, input });
  } catch (e: any) {
    const raw = String(e.stderr || e.message);
    if (/failed to mount local volume|error while mounting volume/i.test(raw)) throw mountError(raw, a);
    if (/read-only file system/i.test(raw)) throw new NetError('READONLY', 'The network drive can only be read, not written. Allow writing in the sharing settings of the router.');
    if (/file exists|cannot create .*: exists/i.test(raw)) throw new NetError('OTHER', 'This drive already has a photo library.');
    if (/permission denied/i.test(raw)) throw new NetError('READONLY', 'This account is not allowed to write on the network drive.');
    throw new NetError('OTHER', 'The network drive could not be used: ' + raw.trim().split('\n').pop()!.slice(-300));
  }
}

const PROBE = `
cat /d/.photo-drives.json 2>/dev/null; echo; echo "@@"
for s in immich-data immich .; do
  if [ -e "/d/$s/library/.immich" ] || [ -e "/d/$s/upload/.immich" ]; then echo "$s"; break; fi
done; echo "@@"
df -kP /d | tail -1`;

export function parseProbe(out: string): Pick<NetworkDrive, 'layout' | 'sizeBytes' | 'freeBytes'> {
  const [marker = '', sub = '', df = ''] = out.split(/^@@$/m).map((x) => x.trim());
  let markerId: string | null = null, dataSubdir = '';
  try {
    const m = JSON.parse(marker);
    if (typeof m.id === 'string' && /^[\w-]+$/.test(m.id)) markerId = m.id;
    if (typeof m.dataSubdir === 'string' && !m.dataSubdir.split(/[\\/]/).includes('..')) dataSubdir = m.dataSubdir;
  } catch { /* no marker */ }
  dataSubdir = dataSubdir || sub;
  // the device name can contain spaces, so read the numbers from the right
  const n = /\s(\d+)\s+\d+\s+(\d+)\s+\d+%\s+\/d$/.exec(df);
  return {
    layout: markerId || dataSubdir ? { markerId, dataSubdir: dataSubdir || 'immich-data' } : null,
    sizeBytes: n ? Number(n[1]) * 1024 : 0, freeBytes: n ? Number(n[2]) * 1024 : null,
  };
}

/** A reachable share, ready to be handed to a drive's Immich. */
export class NetMount {
  private constructor(private a: ShareAddress, private password: string, private ip: string, private root: string) {}

  static async connect(a: ShareAddress, password: string): Promise<{ mount: NetMount; found: ReturnType<typeof parseProbe> }> {
    if (!a.share) throw new NetError('ADDRESS', 'Choose which shared drive to use.');
    const ip = await resolveHost(a.host);
    if (!ip) throw mountError('host is down', a);
    const root = await ensureVolume(a, password, ip);
    const found = parseProbe(await inShare(root, a, PROBE));
    // opening the marker for appending writes nothing, but fails if the share is read-only
    if (found.layout?.markerId) await inShare(root, a, ': >> /d/.photo-drives.json');
    return { mount: new NetMount(a, password, ip, root), found };
  }

  /** Creates the library folder and the marker. Refuses if there is already a marker. */
  async writeMarker(dataSubdir: string, marker: string) {
    await inShare(this.root, this.a, 'set -Ce; mkdir -p "/d/$1"; cat > /d/.photo-drives.json', [dataSubdir], marker);
  }

  /** The Docker volume to use as Immich's /data. */
  dataVolume(dataSubdir: string) { return ensureVolume(this.a, this.password, this.ip, dataSubdir); }

  /** The Docker volume of the whole shared drive. */
  get rootVolume() { return this.root; }

  /** Reads / writes a small text file; `rel` is relative to the share. */
  async readText(rel: string): Promise<string | null> {
    return (await inShare(this.root, this.a, 'if [ -e "/d/$1" ]; then cat "/d/$1"; fi', [rel])) || null;
  }
  async writeText(rel: string, text: string) {
    await inShare(this.root, this.a, 'set -e; mkdir -p "$(dirname "/d/$1")"; cat > "/d/$1.tmp"; mv -f "/d/$1.tmp" "/d/$1"', [rel], text);
  }

  /** Are there originals in the library? */
  async hasPhotos(dataSubdir: string): Promise<boolean> {
    return (await inShare(this.root, this.a, 'ls "/d/$1/library" "/d/$1/upload" 2>/dev/null | grep -v ":$" | grep -v "^$" | head -1 || true', [dataSubdir])).trim() !== '';
  }

  async backups(dataSubdir: string): Promise<string[]> {
    const out = await inShare(this.root, this.a, 'ls "/d/$1/backups" 2>/dev/null || true', [dataSubdir]);
    return out.split('\n').filter((f) => /\.sql\.gz$/.test(f)).sort();
  }
}

// ---------------- finding servers and shares ----------------
export interface FoundServer { host: string; name: string; isFreebox: boolean; sharing: boolean }

async function freeboxInfo(host: string): Promise<{ name: string; model: string } | null> {
  try {
    const r = await fetch(`http://${host}/api_version`, { signal: AbortSignal.timeout(2000), redirect: 'error' });
    const j: any = await r.json();
    return /freebox/i.test(`${j.box_model_name} ${j.device_type}`) ? { name: String(j.device_name || 'Freebox'), model: String(j.box_model_name || '') } : null;
  } catch { return null; }
}

/** Every address of this computer's home networks (Docker's and VPNs' own networks are left out). */
export function homeAddresses(ifaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces()): string[] {
  const out = new Set<string>();
  for (const [name, list] of Object.entries(ifaces)) {
    if (/^(lo|docker|br-|veth|virbr|vEthernet|tun|tap|wg|tailscale|zt)/i.test(name)) continue;
    for (const i of list || []) {
      if (i.family !== 'IPv4' || i.internal || !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(i.address)) continue;
      const base = i.address.split('.').slice(0, 3).join('.');
      for (let n = 1; n < 255; n++) if (`${base}.${n}` !== i.address) out.add(`${base}.${n}`);
    }
  }
  return [...out];
}

/** Looks for everything on the home network that shares files. Freeboxes come first. */
export async function discover(): Promise<FoundServer[]> {
  const ips = homeAddresses();
  const open: string[] = [];
  const queue = [...ips];
  await Promise.all(Array.from({ length: 64 }, async () => {
    for (let ip = queue.shift(); ip; ip = queue.shift()) if (await reach(ip, 900)) open.push(ip);
  }));
  const servers = await Promise.all(open.map(async (host): Promise<FoundServer> => {
    const fb = await freeboxInfo(host);
    if (fb) return { host, name: fb.model ? `${fb.name} (${fb.model})` : fb.name, isFreebox: true, sharing: true };
    const names = await Promise.race([dns.reverse(host).catch(() => []), new Promise<string[]>((r) => setTimeout(() => r([]), 1500))]);
    return { host, name: (names[0] || host).replace(/\.(local|lan|home)\.?$/, ''), isFreebox: false, sharing: true };
  }));
  if (!servers.some((s) => s.isFreebox)) {
    const fb = await freeboxInfo('mafreebox.freebox.fr');
    if (fb) servers.push({ host: 'mafreebox.freebox.fr', name: fb.name, isFreebox: true, sharing: !!(await resolveHost('mafreebox.freebox.fr', 1500)) });
  }
  return servers.sort((x, y) => Number(y.isFreebox) - Number(x.isFreebox) || x.name.localeCompare(y.name));
}

/** Runs a command, giving it `input`; resolves with its exit code and output. */
function ask(cmd: string, args: string[], input: string, timeoutMs: number): Promise<{ code: number; out: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, LC_ALL: 'C.UTF-8' } });
    let out = '';
    const t = setTimeout(() => p.kill('SIGTERM'), timeoutMs);
    p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (out += d));
    p.on('error', (e) => { clearTimeout(t); reject(e); });
    p.on('close', (code) => { clearTimeout(t); resolve({ code: code ?? 1, out }); });
    p.stdin.on('error', () => undefined);
    p.stdin.end(input);
  });
}

/** "smb://host/._usb%20disk" -> "usb disk"; hidden shares (ending in $) are left out. */
export function parseGioShares(out: string): string[] {
  return out.split('\n').map((l) => /^smb:\/\/[^/]+\/(?:\._)?([^/]+)\/?$/.exec(l.trim())?.[1])
    .filter((x): x is string => !!x).map((x) => { try { return decodeURIComponent(x); } catch { return x; } })
    .filter((x) => !x.endsWith('$')).sort((a, b) => a.localeCompare(b));
}

/** Lists a server's shares: $1 = its address, $2 = user name or nothing; the login comes on standard input. */
export const SMB_LIST = `
command -v smbclient >/dev/null || { export DEBIAN_FRONTEND=noninteractive; { apt-get -qq update && apt-get -qq -y install --no-install-recommends smbclient; } >/dev/null 2>&1 </dev/null; } || { echo NOTOOL; exit 0; }
if [ -n "$2" ]; then umask 077; login=$(mktemp); trap 'rm -f "$login"' EXIT; cat > "$login"; set -- "$1" -A "$login"; else set -- "$1" -N; fi
ip=$1; shift
timeout 20 smbclient -g -L "//$ip" "$@" 2>&1 || true`;

/** smbclient's list, one "Disk|name|comment" per line; hidden shares (ending in $) are left out. */
export function parseSmbShares(out: string, withLogin: boolean): string[] {
  const shares = [...out.matchAll(/^Disk\|([^|\r\n]+)\|/gm)].map((m) => m[1]).filter((x) => !x.endsWith('$'));
  if (shares.length || /^IPC\|/m.test(out)) return shares.sort((a, b) => a.localeCompare(b));
  if (/LOGON_FAILURE|ACCESS_DENIED|ACCOUNT_|PASSWORD_/.test(out)) throw new NetError('AUTH', withLogin ? 'Wrong user name or password.' : 'This server asks for a user name and password.');
  throw new NetError('NOLIST', 'The shared drives can\'t be listed on this computer. Type the name of the drive instead.');
}

/** The shared drives of a server. Fails with AUTH if it wants a login, NOLIST if they can't be listed from here. */
export async function listShares(host: string, user: string, password: string): Promise<string[]> {
  const ip = await resolveHost(host);
  if (!ip) throw new NetError('OFFLINE', `${host} does not answer. Check that it is on, that file sharing is enabled on it, and that this computer is on the same network.`);
  if (process.platform === 'win32') {
    // Windows itself refuses servers without a password (such as a Freebox), so ask from the app's own Linux
    await ensureEngine();
    const r = await engineSh(SMB_LIST, [ip, user], 180_000, user ? `username=${user}\npassword=${password}\n` : '');
    return parseSmbShares(r, !!user);
  }
  const h = net.isIP(ip) === 4 ? ip : host;
  const uri = `smb://${user ? encodeURIComponent(user) + '@' : ''}${h}/`;
  let login;
  try { login = await ask('gio', ['mount', ...(user ? [] : ['-a']), uri], user ? `WORKGROUP\n${password}\n` : '', 15_000); }
  catch { throw new NetError('NOLIST', 'The shared drives can\'t be listed on this computer. Type the name of the drive instead.'); }
  const list = await ask('gio', ['list', '-u', uri], '', 15_000);
  if (list.code === 0) return parseGioShares(list.out);
  if (/not supported/i.test(login.out + list.out)) throw new NetError('NOLIST', 'The shared drives can\'t be listed on this computer. Type the name of the drive instead.');
  throw new NetError('AUTH', user ? 'Wrong user name or password.' : 'This server asks for a user name and password.');
}

// ---------------- watching the saved network drives ----------------
/** Knows which saved network drives answer right now. A drive in use must fail twice before it counts as gone. */
export class NetworkWatcher {
  private online = new Map<string, boolean>();
  private misses = new Map<string, number>();
  private alive = new Map<string, () => Promise<boolean>>(); // by drive in use: can its files still be read?
  private timer: NodeJS.Timeout | null = null;
  private round = 0;

  constructor(private saved: () => NetworkDrive[], private test = async (d: NetworkDrive) => !!(await resolveHost(d.host))) {}

  drives(): DetectedDrive[] {
    return this.saved().map((d) => ({
      device: showAddress(d), fsUuid: d.id, label: d.share, fsType: 'cifs', sizeBytes: d.sizeBytes, freeBytes: d.freeBytes,
      mountpoint: this.online.get(d.id) ? d.id : null, removable: true, layout: d.layout, network: true,
    }));
  }

  setOnline(id: string, on: boolean) { this.online.set(id, on); this.misses.set(id, 0); }
  use(id: string, alive: () => Promise<boolean>) { this.alive.set(id, alive); }
  release(id: string) { this.alive.delete(id); }

  async check() {
    this.round++;
    await Promise.all(this.saved().map(async (d) => {
      let ok = await this.test(d);
      const alive = this.alive.get(d.id);
      if (ok && alive && (this.round % 3 === 0 || this.misses.get(d.id))) // after a miss, look again right away
        ok = await alive().catch(() => false);
      if (ok) return this.setOnline(d.id, true);
      const n = (this.misses.get(d.id) || 0) + 1;
      this.misses.set(d.id, n);
      if (!this.alive.has(d.id) || n >= 2) this.online.set(d.id, false);
    }));
  }

  start(intervalMs = 10_000) {
    const loop = async () => { await this.check().catch(() => undefined); this.timer = setTimeout(loop, intervalMs); };
    loop();
  }
  stop() { if (this.timer) clearTimeout(this.timer); }
}
