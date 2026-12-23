// "Phone uploads": a folder on the drive that something else fills (such as Free's phone app, through
// the Freebox). While the drive is open, what arrives there is moved into one profile's library.
// The work itself is in importer/run.ts; this file starts it next to the drive's Immich.
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Job, Line } from '../importer/run';

/** Which folder goes to which profile. Saved on the drive with the library, so every computer knows it. */
export interface Uploads { folder: string; userId: string }
export type ImportResult = Extract<Line, { type: 'end' }>;

export const QUIET_MS = 20_000;

/** A folder of the drive, written with /, that is not the drive itself, hidden, or part of the library. */
export function checkFolder(folder: string, dataSubdir: string): string {
  const parts = folder.split(/[\\/]/).filter(Boolean);
  const data = dataSubdir.split(/[\\/]/).filter((x) => x && x !== '.').join('/').toLowerCase();
  const clean = parts.join('/');
  const low = clean.toLowerCase();
  const immichs = ['library', 'upload', 'thumbs', 'encoded-video', 'profile', 'backups', 'photo-drives'];
  const inLibrary = data ? low === data || low.startsWith(data + '/') || data.startsWith(low + '/') : immichs.includes(parts[0]?.toLowerCase());
  if (!parts.length || parts.some((p) => p.startsWith('.') || /[\x00-\x1f]/.test(p)) || inLibrary) throw new Error('That folder can\'t be used for phone uploads.');
  return clean;
}

export function parseUploads(v: any, dataSubdir: string): Uploads | null {
  try { return typeof v?.userId === 'string' && typeof v.folder === 'string' ? { folder: checkFolder(v.folder, dataSubdir), userId: v.userId } : null; }
  catch { return null; }
}

/** The program for `node -`, with its job in it: it goes in through stdin, so the sign-in never shows in a list of processes. */
export const importProgram = (job: Job) => program('run', job);
export function program(what: 'run' | 'check', job: unknown): string {
  const code = fs.readFileSync(path.join(__dirname, '../importer/run.js'), 'utf8').replace(/^\/\/# sourceMappingURL.*$/m, '');
  return `${code}
${what}(${JSON.stringify(job)}, (l) => process.stdout.write(JSON.stringify(l) + '\\n'))
  .catch((e) => { process.stderr.write(String(e && e.message || e)); process.exitCode = 1; });
`;
}

const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** What to tell the user, or '' when there is nothing worth saying. */
export function describe(r: ImportResult, folder: string): string {
  const k = r.kept, out: string[] = [];
  if (r.moved) out.push(`${n(r.moved, 'item', 'items')} moved from "${folder}" into your library.`);
  if (r.duplicates) out.push(`${n(r.duplicates, 'was', 'were')} already in your library, so the extra ${r.duplicates === 1 ? 'copy was' : 'copies were'} removed.`);
  if (k.unfinished) out.push(`${n(k.unfinished, 'is', 'are')} not completely uploaded yet and stayed in the folder.`);
  if (k.trashed) out.push(`${n(k.trashed, 'is', 'are')} in your Immich trash, so ${k.trashed === 1 ? 'it' : 'they'} stayed in the folder.`);
  if (k.different) out.push(`${n(k.different, 'has a damaged copy', 'have damaged copies')} in your library, so the good ${k.different === 1 ? 'one' : 'ones'} stayed in the folder.`);
  if (k.failed) out.push(`${n(k.failed, 'item', 'items')} could not be moved and stayed in the folder. They are tried again later.`);
  return out.join(' ');
}
