// Windows only: where Immich runs. Docker lives in a small private Linux (a WSL distribution
// called "PhotoDrives") that this app installs, starts and stops by itself, so there is no
// Docker Desktop to install or keep open. Nothing in here is used on Linux.
//
// The app mounts each photo drive into that Linux itself (/mnt/pd/<letter>): Windows does not
// do it for USB drives plugged in later, and an automatic mount would keep Eject from working.
import { ChildProcess, spawn } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { dataRoot } from './store';
import { SETUP_SCRIPT } from './engine-setup';

export const DISTRO = 'PhotoDrives';
/** Raise this when SETUP_SCRIPT changes: the script then runs again on existing installs. */
export const ENGINE_VERSION = 1;
export const onWindows = process.platform === 'win32';

export type EngineState = 'ready' | 'wsl' | 'restart' | 'engine';

// ---------------- running commands ----------------
export interface Ran { code: number; out: string; err: string }

const wslEnv = () => ({ ...process.env, WSL_UTF8: '1' });
/** The real program: the one in System32 is only a stub that offers to install it. */
const wslExe = () => path.join(process.env.ProgramFiles || 'C:\\Program Files', 'WSL', 'wsl.exe');

function runRaw(cmd: string, args: string[], opts: { input?: string; timeoutMs?: number; onLine?: (l: string) => void } = {}): Promise<Ran> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { windowsHide: true, env: wslEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    const t = opts.timeoutMs ? setTimeout(() => { err += '\nit took too long and was stopped'; p.kill(); }, opts.timeoutMs) : null;
    p.stdout.on('data', (d) => { out += d; if (opts.onLine) for (const l of String(d).split('\n')) if (l.trim()) opts.onLine(l.trim()); });
    p.stderr.on('data', (d) => (err += d));
    p.on('error', (e) => { if (t) clearTimeout(t); reject(e); });
    p.on('close', (code) => { if (t) clearTimeout(t); resolve({ code: code ?? 1, out, err }); });
    p.stdin.on('error', () => undefined);
    p.stdin.end(opts.input ?? '');
  });
}

/** PowerShell gets the script encoded, so no quoting can go wrong. */
export function powershell(script: string, timeoutMs = 60_000): Promise<Ran> {
  const enc = Buffer.from(`$ProgressPreference='SilentlyContinue';[Console]::OutputEncoding=[Text.Encoding]::UTF8;${script}`, 'utf16le').toString('base64');
  return runRaw('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc], { timeoutMs });
}

/**
 * The Windows command that runs `argv` inside the app's Linux. wsl.exe has its own ideas about
 * quotes, spaces and $, so the arguments travel as base64 and pd-run unpacks them.
 */
export function wslCommand(argv: string[]): [string, string[]] {
  const packed = Buffer.from(argv.map((a) => a + '\0').join('')).toString('base64');
  return [wslExe(), ['-d', DISTRO, '-u', 'root', '--cd', '/', '--exec', '/usr/local/bin/pd-run', packed]];
}
export const spawnEnv = wslEnv;

async function inEngine(argv: string[], timeoutMs = 60_000, input?: string): Promise<string> {
  const [cmd, args] = wslCommand(argv);
  const r = await runRaw(cmd, args, { timeoutMs, input });
  if (r.code !== 0) throw Object.assign(new Error((r.err || r.out).trim().slice(-500) || `code ${r.code}`), { code: r.code });
  return r.out;
}
/** Runs a shell script in the app's Linux; `args` are $1, $2… */
export const engineSh = (script: string, args: string[] = [], timeoutMs?: number, input?: string) => inEngine(['sh', '-ec', script, 'sh', ...args], timeoutMs, input);

// ---------------- paths ----------------
const letterOf = (p: string) => /^([A-Za-z]):/.exec(p)?.[1].toLowerCase();

/** E:\immich-data -> /mnt/pd/e/immich-data. The drive must have been mounted with mountLetter. */
export function enginePath(p: string): string {
  const l = letterOf(p);
  if (!l) throw new Error(`Not a Windows path: ${p}`);
  return path.posix.join('/mnt/pd', l, ...p.slice(2).split(/[\\/]/).filter((x) => x && x !== '.'));
}

/** Folder for a drive's database and cache: inside the app's Linux, because Postgres can't work on a Windows disk. */
export const engineDriveDir = (id: string) => `/var/lib/photo-drives/${id}`;

/** Makes a Windows drive visible to Docker. `fresh` connects it again even if it already was (it may have been unplugged since). */
export async function mountLetter(p: string, fresh = false): Promise<void> {
  const l = letterOf(p);
  if (!l) throw new Error(`Not a Windows drive: ${p}`);
  const at = `/mnt/pd/${l}`;
  // a drive that was pulled out leaves a dead mount behind: replace it
  await engineSh(`
    if [ "$3" = keep ] && mountpoint -q "$1" && [ -n "$(timeout 5 ls -A "$1" 2>/dev/null)" ]; then exit 0; fi
    umount -l "$1" 2>/dev/null || true
    mkdir -p "$1"
    mount -t drvfs "$2" "$1" -o noatime
    mountpoint -q "$1"`, [at, `${l.toUpperCase()}:`, fresh ? 'fresh' : 'keep']).catch((e) => {
    throw new Error('The drive could not be connected to Immich. Unplug it, plug it back in and try again. ' + e.message);
  });
}

export async function unmountLetter(p: string): Promise<void> {
  const l = letterOf(p);
  if (l) await engineSh('sync; if mountpoint -q "$1"; then umount "$1" || umount -l "$1"; fi', [`/mnt/pd/${l}`]);
}

// ---------------- installed? running? ----------------
const stateFile = () => path.join(dataRoot(), 'engine.json');
interface Saved { version?: number; restartNeededSince?: number }
const readSaved = (): Saved => { try { return JSON.parse(fs.readFileSync(stateFile(), 'utf8')); } catch { return {}; } };
const writeSaved = (s: Saved) => { fs.mkdirSync(dataRoot(), { recursive: true }); fs.writeFileSync(stateFile(), JSON.stringify(s)); };
const bootTime = () => Date.now() - os.uptime() * 1000;

/** What is left to set up. `saved.restartNeededSince` is when Windows features were turned on. */
export function nextState(o: { wslInstalled: boolean; saved: Saved; bootedAt: number }): EngineState {
  if (o.saved.restartNeededSince && o.bootedAt < o.saved.restartNeededSince) return 'restart';
  if (!o.wslInstalled) return 'wsl';
  return o.saved.version === ENGINE_VERSION ? 'ready' : 'engine';
}

export function engineState(): EngineState {
  if (!onWindows) return 'ready';
  return nextState({ wslInstalled: fs.existsSync(wslExe()), saved: readSaved(), bootedAt: bootTime() });
}

let engine: ChildProcess | null = null;
let starting: Promise<void> | null = null;

/** Starts Docker in the app's Linux and keeps it alive (Windows stops a Linux nobody is using). */
export function ensureEngine(): Promise<void> {
  if (engine && engine.exitCode === null && engine.signalCode === null) return starting || Promise.resolve();
  if (engineState() !== 'ready') return Promise.reject(new Error('Photo Drives is not set up on this computer yet. Go to the first screen and finish the setup.'));
  return (starting = startEngine().catch((e) => { stopChild(); throw e; }).finally(() => { starting = null; }));
}

const stopChild = () => { engine?.kill(); engine = null; };

async function startEngine() {
  const [cmd, args] = wslCommand(['/usr/local/bin/pd-engine']);
  let log = '';
  const p = engine = spawn(cmd, args, { windowsHide: true, env: wslEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
  const keep = (d: Buffer) => { log = (log + d).slice(-4000); };
  p.stdout!.on('data', keep); p.stderr!.on('data', keep);
  p.on('error', (e) => { log += e.message; });
  for (let i = 0; i < 60; i++) {
    if (p.exitCode !== null) break;
    if (await inEngine(['docker', 'info', '--format', 'x'], 10_000).then(() => true, () => false)) return mountLetter(dataRoot());
    await new Promise((r) => setTimeout(r, 1000));
  }
  const file = path.join(dataRoot(), 'engine-error.log');
  try { fs.writeFileSync(file, log); } catch { /* only for troubleshooting */ }
  throw new Error(`The part that runs Immich did not start. Restart Windows and try again. The technical details are in ${file}`);
}

/** Called when the app quits, after every drive is closed. */
export async function stopEngine() {
  if (!onWindows || !engine) return;
  await engineSh('pkill -TERM -x dockerd || true; for i in $(seq 20); do pgrep -x dockerd >/dev/null || break; sleep 0.5; done; sync', [], 20_000).catch(() => undefined);
  stopChild();
  await runRaw(wslExe(), ['--terminate', DISTRO], { timeoutMs: 15_000 }).catch(() => undefined);
}

// ---------------- one-time setup ----------------
const UBUNTU = 'https://cdimage.ubuntu.com/ubuntu-base/releases/24.04/release/';

/** Newest image in Ubuntu's checksum list: { file, sha256 }. */
export function pickImage(sums: string): { file: string; sha256: string } {
  const found = [...sums.matchAll(/^([0-9a-f]{64}) [ *](ubuntu-base-24\.04(?:\.(\d+))?-base-amd64\.tar\.gz)$/gm)]
    .sort((a, b) => Number(a[3] || 0) - Number(b[3] || 0)).pop();
  if (!found) throw new Error('Ubuntu\'s download page has changed. Photo Drives needs an update.');
  return { file: found[2], sha256: found[1] };
}

async function download(onProgress: (m: string) => void): Promise<string> {
  const get = async (u: string) => {
    const r = await fetch(u).catch(() => null);
    if (!r?.ok) throw new Error('The download failed. Check your internet connection and try again.');
    return r;
  };
  const { file, sha256 } = pickImage(await (await get(UBUNTU + 'SHA256SUMS')).text());
  onProgress('Downloading a small Linux (30 MB)…');
  const data = Buffer.from(await (await get(UBUNTU + file)).arrayBuffer());
  if (crypto.createHash('sha256').update(data).digest('hex') !== sha256) throw new Error('The download was damaged. Try again.');
  const to = path.join(dataRoot(), file);
  fs.mkdirSync(dataRoot(), { recursive: true });
  fs.writeFileSync(to, data);
  return to;
}

/** Turns on the Windows feature that runs Linux. Windows asks for permission; a restart is needed after. */
async function installWsl(onProgress: (m: string) => void): Promise<EngineState> {
  onProgress('Windows is asking for your permission…');
  const r = await powershell(`
    try { $p = Start-Process -FilePath "$env:SystemRoot\\System32\\wsl.exe" -ArgumentList '--install','--no-distribution' -Verb RunAs -Wait -PassThru; "exit $($p.ExitCode)" }
    catch { "refused $($_.Exception.Message)" }`, 1_800_000);
  if (/^refused/m.test(r.out)) throw new Error('Windows did not get your permission, so nothing was changed. Click the button to try again.');
  if (!fs.existsSync(wslExe())) throw new Error(`Windows could not turn on its Linux feature (${r.out.trim() || r.err.trim().slice(-200)}). Run Windows Update, restart, then try again.`);
  writeSaved({ ...readSaved(), restartNeededSince: Date.now() });
  return 'restart';
}

async function installEngine(onProgress: (m: string) => void): Promise<EngineState> {
  const list = await runRaw(wslExe(), ['--list', '--quiet'], { timeoutMs: 60_000 });
  const exists = list.out.split(/\r?\n/).some((l) => l.trim() === DISTRO);
  if (!exists) {
    const image = await download(onProgress);
    onProgress('Installing it…');
    const r = await runRaw(wslExe(), ['--import', DISTRO, path.join(dataRoot(), 'engine'), image, '--version', '2'], { timeoutMs: 600_000 });
    fs.rmSync(image, { force: true });
    if (r.code !== 0) {
      const why = (r.out + r.err).trim();
      if (/0x80370102|HYPERV_NOT_INSTALLED|virtual machine platform|virtualization/i.test(why)) throw new Error('Windows can\'t run Linux yet. Restart Windows (choose Restart, not Shut down). If this comes back, virtualization is turned off in the PC\'s BIOS.');
      throw new Error('The small Linux could not be installed: ' + why.slice(-300));
    }
  }
  onProgress('Installing Docker in it (a few minutes)…');
  const s = await runRaw(wslExe(), ['-d', DISTRO, '-u', 'root', '--cd', '/', '--exec', 'bash', '-s'], {
    input: SETUP_SCRIPT, timeoutMs: 1_800_000, onLine: (l) => { if (l.startsWith('STEP ')) onProgress(l.slice(5)); },
  });
  if (s.code !== 0 || !/^DONE$/m.test(s.out)) {
    fs.writeFileSync(path.join(dataRoot(), 'engine-setup.log'), s.out + '\n' + s.err);
    throw new Error('Installing Docker did not finish. Check your internet connection and try again. The technical details are in ' + path.join(dataRoot(), 'engine-setup.log'));
  }
  await runRaw(wslExe(), ['--terminate', DISTRO], { timeoutMs: 30_000 }); // its settings are read when it starts
  writeSaved({ version: ENGINE_VERSION });
  onProgress('Starting it…');
  await ensureEngine();
  return 'ready';
}

/** Does the next step of the setup and returns what is left. */
export async function setupEngine(onProgress: (m: string) => void): Promise<EngineState> {
  const s = engineState();
  if (s === 'wsl') return installWsl(onProgress);
  if (s === 'engine') return installEngine(onProgress);
  return s;
}

/** Restarts Windows; the app opens again by itself afterwards to finish the setup. */
export async function restartWindows(appExe: string) {
  await runRaw('reg.exe', ['add', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce', '/v', 'PhotoDrives', '/t', 'REG_SZ', '/d', `"${appExe}"`, '/f'], { timeoutMs: 10_000 }).catch(() => undefined);
  await runRaw('shutdown.exe', ['/r', '/t', '3'], { timeoutMs: 10_000 });
}
