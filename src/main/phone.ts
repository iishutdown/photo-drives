// "Connect your phone": while sharing is on, a small proxy on the local network
// forwards to the drive's Immich (which itself only listens on 127.0.0.1).
// The QR code holds a one-time link; opening it logs the phone in as the chosen
// profile (no password typed, none in the link) and lands on the Immich timeline.
import * as http from 'node:http';
import * as dgram from 'node:dgram';
import * as net from 'node:net';
import * as os from 'node:os';
import * as crypto from 'node:crypto';

export const PHONE_PORT_OFFSET = 6000; // drive on 2283 -> phones use 8283

export interface LoginGrant { driveId: string; userId: string; name: string; needsPin: boolean; expires: number; tries: number }

export interface PhoneShareDeps {
  /** logs the profile in (checking the PIN if one is set) and returns an Immich access token */
  login(driveId: string, userId: string, pin?: string): Promise<string>;
  /** a phone signed in, with the QR code or in the Immich app */
  signedIn?(driveId: string): void;
}

/** This computer's address on the network that leads to the internet: the one a phone on the Wi-Fi can reach. */
export async function lanAddress(): Promise<string | null> {
  const s = dgram.createSocket('udp4');
  try { // "connecting" UDP sends nothing, it only makes the system choose the adapter
    await new Promise<void>((resolve, reject) => { s.once('error', reject); s.connect(53, '1.1.1.1', resolve); });
    const a = s.address().address;
    if (net.isIPv4(a) && a !== '0.0.0.0') return a;
  } catch { /* no internet: look at the adapters */ } finally { s.close(); }
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    if (/^(vEthernet|docker|br-|virbr|VirtualBox|VMware|Loopback|Tailscale|ZeroTier)/i.test(name)) continue; // not the Wi-Fi a phone is on
    for (const a of addrs || []) if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')) return a.address;
  }
  return null;
}

const page = (title: string, body: string) => `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{font-family:system-ui,sans-serif;background:#0f0f12;color:#ececf1;display:grid;place-items:center;min-height:90vh;margin:0}
.c{background:#18181d;border:1px solid #2c2c35;border-radius:18px;padding:28px;width:min(360px,88vw);text-align:center}
input{font-size:30px;letter-spacing:12px;text-align:center;width:100%;box-sizing:border-box;padding:12px;border-radius:12px;border:1px solid #2c2c35;background:#212128;color:#fff}
button{margin-top:16px;width:100%;padding:14px;border:0;border-radius:999px;background:#adcbfa;color:#0b1020;font-size:17px;font-weight:600}
.e{color:#ff6b6b;min-height:20px;margin-top:10px}</style></head><body><div class="c">${body}</div></body></html>`;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

export class PhoneShare {
  private server: http.Server | null = null;
  private grants = new Map<string, LoginGrant>();
  private sockets = new Set<net.Socket>();
  driveId: string | null = null;
  port = 0;
  host: string | null = null;

  constructor(private deps: PhoneShareDeps) {}

  get active() { return !!this.server; }

  async start(driveId: string, immichPort: number, listenPort = immichPort + PHONE_PORT_OFFSET): Promise<void> {
    if (this.server && this.driveId === driveId) return;
    await this.stop();
    const host = await lanAddress();
    if (!host) throw new Error('This computer is not connected to a network.');
    const target = { host: '127.0.0.1', port: immichPort };
    const server = http.createServer((req, res) => this.handle(req, res, target));
    server.on('upgrade', (req, socket, head) => {           // websockets (live updates in Immich)
      const up = net.connect(target.port, target.host, () => {
        up.write(`${req.method} ${req.url} HTTP/${req.httpVersion}\r\n` +
          Object.entries(req.headers).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`).join('\r\n') + '\r\n\r\n');
        if (head?.length) up.write(head);
        socket.pipe(up).pipe(socket);
      });
      up.on('error', () => socket.destroy());
      socket.on('error', () => up.destroy());
    });
    server.on('connection', (s) => { this.sockets.add(s); s.on('close', () => this.sockets.delete(s)); });
    server.requestTimeout = 0; server.headersTimeout = 60_000; server.timeout = 0; // big video uploads
    const port = listenPort;
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(port, '0.0.0.0', resolve); });
    this.server = server; this.driveId = driveId; this.port = port; this.host = host;
  }

  async stop() {
    const s = this.server;
    this.server = null; this.driveId = null; this.grants.clear();
    if (!s) return;
    for (const sock of this.sockets) sock.destroy();
    await new Promise<void>((r) => s.close(() => r()));
  }

  /** A single-use link valid for 5 minutes. */
  createLink(userId: string, name: string, needsPin: boolean): { url: string; expires: number } {
    if (!this.server || !this.driveId) throw new Error('Phone sharing is not on.');
    const now = Date.now();
    for (const [k, g] of this.grants) if (g.expires < now) this.grants.delete(k);
    const t = crypto.randomBytes(18).toString('base64url');
    const expires = now + 5 * 60_000;
    this.grants.set(t, { driveId: this.driveId, userId, name, needsPin, expires, tries: 0 });
    return { url: `http://${this.host}:${this.port}/phone-login?t=${t}`, expires };
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse, target: { host: string; port: number }) {
    const url = new URL(req.url || '/', 'http://x');
    if (url.pathname === '/phone-login') return this.phoneLogin(req, res, url);
    // Host is passed through unchanged: Immich v4 rejects cookie requests whose Origin
    // doesn't match the Host the browser used.
    const login = req.method === 'POST' && url.pathname === '/api/auth/login';
    const fwd = http.request({ ...target, method: req.method, path: req.url, headers: req.headers }, (up) => {
      if (login && up.statusCode! < 300 && this.driveId) this.deps.signedIn?.(this.driveId);
      res.writeHead(up.statusCode || 502, up.headers);
      up.pipe(res);
    });
    fwd.setTimeout(0);
    fwd.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end('Immich is not reachable. Is the drive still open on the computer?'); });
    req.pipe(fwd);
  }

  private async phoneLogin(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
    const send = (code: number, html: string) => { res.writeHead(code, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); res.end(html); };
    let t = url.searchParams.get('t') || '';
    let pin: string | undefined;
    if (req.method === 'POST') {
      const body = await new Promise<string>((r) => { let b = ''; req.on('data', (d) => { if (b.length < 4096) b += d; }); req.on('end', () => r(b)); });
      const f = new URLSearchParams(body); t = f.get('t') || ''; pin = f.get('pin') || '';
    }
    const g = this.grants.get(t);
    if (!g || g.expires < Date.now()) {
      this.grants.delete(t);
      return send(410, page('Link expired', '<h2>This QR code has expired</h2><p>On the computer, click “Connect your phone” again and scan the new code.</p>'));
    }
    if (g.needsPin && pin === undefined) {
      return send(200, page('PIN', `<h2>PIN for ${esc(g.name)}</h2><form method="post" action="/phone-login">
        <input type="hidden" name="t" value="${esc(t)}"><input name="pin" type="password" inputmode="numeric" autofocus maxlength="8">
        <button>Open</button></form>`));
    }
    try {
      const token = await this.deps.login(g.driveId, g.userId, pin);
      this.grants.delete(t); // single use
      this.deps.signedIn?.(g.driveId);
      const age = 400 * 86400;
      res.writeHead(302, {
        location: '/photos',
        'cache-control': 'no-store',
        'set-cookie': [
          `immich_access_token=${token}; Path=/; Max-Age=${age}; HttpOnly; SameSite=Lax`,
          `immich_auth_type=password; Path=/; Max-Age=${age}; HttpOnly; SameSite=Lax`,
          `immich_is_authenticated=true; Path=/; Max-Age=${age}; SameSite=Lax`,
        ],
      });
      res.end();
    } catch (e: any) {
      if (e.code === 'PIN') {
        if (++g.tries >= 5) { this.grants.delete(t); return send(429, page('Locked', '<h2>Too many wrong PINs</h2><p>Make a new QR code on the computer.</p>')); }
        return send(401, page('PIN', `<h2>PIN for ${esc(g.name)}</h2><form method="post" action="/phone-login">
          <input type="hidden" name="t" value="${esc(t)}"><input name="pin" type="password" inputmode="numeric" autofocus maxlength="8">
          <div class="e">Wrong PIN</div><button>Open</button></form>`));
      }
      send(500, page('Error', `<h2>Could not sign in</h2><p>${esc(e.message)}</p>`));
    }
  }
}
