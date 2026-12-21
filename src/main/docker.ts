// Runs docker / docker compose. If this login session doesn't have the docker
// group yet (added but not logged out/in), falls back to `sg docker`.
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
let useSg: boolean | null = null;

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

async function detect(): Promise<boolean> {
  if (useSg !== null) return useSg;
  if (process.platform === 'win32') return (useSg = false);
  try { await run('docker', ['info', '--format', '{{.ServerVersion}}']); useSg = false; }
  catch (e: any) {
    if (!/permission denied/i.test(String(e.stderr))) throw new Error('Docker is not running: ' + (e.stderr || e.message));
    try { await run('sg', ['docker', '-c', 'docker info --format x']); useSg = true; }
    catch { throw new Error('No access to Docker yet. Log out of your computer and back in once (you were just added to the "docker" group).'); }
  }
  return useSg;
}

export interface RunOpts { input?: string; timeoutMs?: number; cwd?: string }

/** docker <args>, returns stdout. */
export async function docker(args: string[], opts: RunOpts = {}): Promise<string> {
  const sg = await detect();
  const [cmd, argv] = sg ? ['sg', ['docker', '-c', ['docker', ...args].map(q).join(' ')]] : ['docker', args];
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, argv as string[], { cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    const t = opts.timeoutMs ? setTimeout(() => p.kill('SIGTERM'), opts.timeoutMs) : null;
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => {
      if (t) clearTimeout(t);
      code === 0 ? resolve(out) : reject(Object.assign(new Error(`docker ${args.slice(0, 3).join(' ')} failed: ${err.trim().slice(-800)}`), { stderr: err, code }));
    });
    if (opts.input !== undefined) p.stdin.end(opts.input); else p.stdin.end();
  });
}

/**
 * Pipes one docker command's output straight into another's input, without holding it in
 * memory (a database dump is bigger than the longest string Node allows, 512 MB).
 */
export async function dockerPipe(from: string[], to: string[], timeoutMs: number): Promise<void> {
  const sg = await detect();
  const start = (args: string[], stdio: any) => sg
    ? spawn('sg', ['docker', '-c', ['docker', ...args].map(q).join(' ')], { stdio })
    : spawn('docker', args, { stdio });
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
