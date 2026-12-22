// Runs docker / docker compose. If this login session doesn't have the docker
// group yet (added but not logged out/in), falls back to `sg docker`.
// On Windows, docker runs inside the app's own Linux (see engine.ts).
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { ensureEngine, onWindows, spawnEnv, wslCommand } from './engine';

const run = promisify(execFile);
let useSg: boolean | null = null;

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

async function detect(): Promise<boolean> {
  if (useSg !== null) return useSg;
  if (onWindows) { await ensureEngine(); return false; }
  try { await run('docker', ['info', '--format', '{{.ServerVersion}}']); useSg = false; }
  catch (e: any) {
    if (!/permission denied/i.test(String(e.stderr))) throw new Error('Docker is not running: ' + (e.stderr || e.message));
    try { await run('sg', ['docker', '-c', 'docker info --format x']); useSg = true; }
    catch { throw new Error('No access to Docker yet. Log out of your computer and back in once (you were just added to the "docker" group).'); }
  }
  return useSg;
}

/** The real command line for `docker <args>` on this computer. */
function commandLine(sg: boolean, args: string[]): [string, string[]] {
  if (onWindows) return wslCommand(['docker', ...args]);
  return sg ? ['sg', ['docker', '-c', ['docker', ...args].map(q).join(' ')]] : ['docker', args];
}
const spawnOpts = () => (onWindows ? { env: spawnEnv(), windowsHide: true } : {});

export interface RunOpts {
  input?: string; timeoutMs?: number; cwd?: string;
  /** answers for a command that asks questions: each is sent once, when its question shows up in the output */
  answers?: { when: RegExp; send: string }[];
  /** gets each line of the output as soon as it is there */
  onLine?: (line: string) => void;
}

/** docker <args>, returns stdout. */
export async function docker(args: string[], opts: RunOpts = {}): Promise<string> {
  const sg = await detect();
  const [cmd, argv] = commandLine(sg, args);
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, argv, { cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'], ...spawnOpts() });
    let out = '', err = '', timedOut = false;
    const pending = [...(opts.answers || [])];
    const t = opts.timeoutMs ? setTimeout(() => { timedOut = true; p.kill('SIGTERM'); }, opts.timeoutMs) : null;
    let seen = 0;
    p.stdout.on('data', (d) => {
      out += d;
      if (opts.onLine) for (let i; (i = out.indexOf('\n', seen)) >= 0; seen = i + 1) opts.onLine(out.slice(seen, i));
      for (const a of pending.filter((x) => x.when.test(out))) {
        pending.splice(pending.indexOf(a), 1);
        p.stdin.write(a.send);
        if (!pending.length) p.stdin.end();
      }
    });
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => {
      if (t) clearTimeout(t);
      code === 0 ? resolve(out) : reject(Object.assign(new Error(`docker ${args.slice(0, 3).join(' ')} failed: ${timedOut ? 'it took too long and was stopped. ' : ''}${err.trim().slice(-800)}`), { stderr: err, code }));
    });
    p.stdin.on('error', () => undefined); // the command may end before reading everything
    if (opts.answers?.length) return;
    if (opts.input !== undefined) p.stdin.end(opts.input); else p.stdin.end();
  });
}

/**
 * Pipes one docker command's output straight into another's input, without holding it in
 * memory (a database dump is bigger than the longest string Node allows, 512 MB).
 */
export async function dockerPipe(from: string[], to: string[], timeoutMs: number): Promise<void> {
  const sg = await detect();
  const start = (args: string[], stdio: any) => spawn(...commandLine(sg, args), { stdio, ...spawnOpts() });
  const a = start(from, ['ignore', 'pipe', 'pipe']);
  const b = start(to, ['pipe', 'ignore', 'pipe']);
  const kill = () => { a.kill('SIGTERM'); b.kill('SIGTERM'); };
  const t = setTimeout(kill, timeoutMs);
  const done = (p: typeof a, args: string[]) => new Promise<void>((resolve, reject) => {
    let err = '';
    p.stderr!.on('data', (d) => (err = (err + d).slice(-4000)));
    p.on('error', reject);
    p.on('close', (code) => code === 0 ? resolve()
      : reject(new Error(`docker ${args.slice(0, 3).join(' ')} failed: ${err.trim().slice(-800)}`)));
  });
  b.stdin!.on('error', () => undefined); // the exit code of b tells the real story
  a.stdout!.pipe(b.stdin!);
  try { await Promise.all([done(a, from), done(b, to)]); }
  catch (e) { kill(); throw e; }
  finally { clearTimeout(t); }
}

export const compose = (project: string, file: string, args: string[], opts: RunOpts = {}) =>
  docker(['compose', '-p', project, '-f', file, ...args], opts);

export async function gpuAvailable(): Promise<boolean> {
  try {
    const info = await docker(['info', '--format', '{{json .Runtimes}}']);
    return /nvidia/.test(info);
  } catch { return false; }
}
