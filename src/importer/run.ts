// Moves finished uploads from a folder on the drive into Immich. It runs inside a container next to
// the drive's Immich (see main/importer.ts), because that is the one place that can read the drive on
// every system, plugged in or on the network. It only uses what Node itself has.
//
// An original is deleted from the folder only after the copy in the library has been read back from
// the drive and is the same, byte for byte. Everything else stays where it is.
import { spawn } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

export interface Job {
  /** Immich's address and the profile's sign-in */
  url: string; token: string;
  /** the folder to empty, and where Immich's /data is, as this container sees them */
  folder: string; data: string;
  /** a file has to stay the same for this long before it is touched */
  quietMs: number;
}

/** Why a file was left in the folder. */
export type Kept = 'unfinished' | 'trashed' | 'different' | 'failed';
/** How a file is doing: on its way, in the library ('duplicates': it was there already), or left in the folder. */
export type ItemState = 'found' | 'checking' | 'copying' | 'verifying' | 'moved' | 'duplicates' | Kept;
export type Line =
  | { type: 'found'; files: { name: string; size: number; mtimeMs: number }[] }
  | { type: 'item'; index: number; state: ItemState; id?: string }
  | { type: 'progress'; done: number; total: number }
  | { type: 'end'; moved: number; duplicates: number; other: number; kept: Record<Kept, number>; error?: string };

interface Found { file: string; size: number; mtimeMs: number }

// ---------------- is the file all there? ----------------
const read = (fd: number, at: number, n: number) => {
  const b = Buffer.alloc(n);
  return b.subarray(0, fs.readSync(fd, b, 0, n, at));
};

/** Counts the end-of-image marks after the first scan starts; the preview hidden in the header has its own, which doesn't count. */
function jpegComplete(fd: number, size: number): boolean {
  let at = 2, several = false;
  for (;;) {
    const s = read(fd, at, 8);
    if (s.length < 4 || s[0] !== 0xff) return false;
    if (s[1] === 0xff) { at++; continue; } // padding
    if (s[1] === 0xe2 && s.toString('latin1', 4, 8) === 'MPF\0') several = true; // more pictures follow, e.g. for HDR
    at += 2 + s.readUInt16BE(2);
    if (at >= size) return false;
    if (s[1] === 0xda) break;
  }
  let ends = 0, last = 0;
  while (at < size) {
    const b = read(fd, at, 1 << 20);
    if (!b.length) return false;
    if (last === 0xff && b[0] === 0xd9) ends++;
    for (let i = b.indexOf('ffd9', 0, 'hex'); i >= 0; i = b.indexOf('ffd9', i + 2, 'hex')) ends++;
    if (ends >= (several ? 2 : 1)) return true;
    last = b[b.length - 1]; at += b.length;
  }
  return false;
}

/** Room that was reserved for the file but not filled yet. */
const emptyEnd = (fd: number, size: number) => read(fd, Math.max(0, size - 4096), 4096).every((x) => x === 0);

/** HEIC, MOV and MP4 are a row of boxes that each start with their length: the last one has to end where the file ends. */
function boxesComplete(fd: number, size: number): boolean {
  const seen = new Set<string>();
  let at = 0, type = '';
  while (at < size) {
    const h = read(fd, at, 16);
    if (h.length < 8) return false;
    let n = h.readUInt32BE(0);
    type = h.toString('latin1', 4, 8);
    if (!/^[\x20-\x7e\xa9]{4}$/.test(type)) return false;
    if (n === 1) { if (h.length < 16) return false; n = Number(h.readBigUInt64BE(8)); }
    else if (n === 0) n = size - at; // "up to the end of the file"
    if (n < 8) return false;
    seen.add(type); at += n;
  }
  if (at !== size || !(seen.has('moov') || seen.has('meta'))) return false;
  return ['free', 'skip'].includes(type) || !emptyEnd(fd, size);
}

function pngComplete(fd: number, size: number): boolean {
  for (let at = 8; at < size;) {
    const h = read(fd, at, 8);
    if (h.length < 8) return false;
    at += 12 + h.readUInt32BE(0);
    if (h.toString('latin1', 4, 8) === 'IEND') return at <= size;
  }
  return false;
}

const CHECKED = /\.(jpe?g|jfif|png|gif|webp|hei[cf]|hif|avif|mov|mp4|m4v|3gpp?)$/i;

/** False for a file that is cut off. Goes by the content, because phones also give pictures the wrong extension. */
export function isComplete(file: string): boolean {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const h = read(fd, 0, 12);
    if (h.length < 12) return false;
    const four = (at: number) => h.toString('latin1', at, at + 4);
    if (h[0] === 0xff && h[1] === 0xd8) return jpegComplete(fd, size);
    if (four(0) === '\x89PNG') return pngComplete(fd, size);
    if (four(0) === 'GIF8') return read(fd, size - 2, 2).toString('hex') === '003b';
    if (four(0) === 'RIFF') return h.readUInt32LE(4) + 8 <= size && !emptyEnd(fd, size);
    if (['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip'].includes(four(4))) return boxesComplete(fd, size);
    return !CHECKED.test(file); // other kinds (raw photos, old video formats) can't be checked
  } finally { fs.closeSync(fd); }
}

/**
 * The date to use for a file that has none inside, which Immich prefers. An upload gets today's date, but
 * many names tell the real one: 20230227_161133.jpg, IMG-20211206-WA0005.jpg, Screenshot 2024-01-05 at 10.20.30.png
 */
export function dateOf(name: string, mtimeMs: number): Date {
  const m = /(?<!\d)((?:19|20)\d\d)([-_.]?)(\d\d)\2(\d\d)(?:(?:[-_ T]| at )(\d\d)([-_.:]?)(\d\d)\6(\d\d))?(?!\d)/.exec(name);
  if (m) {
    const [y, mo, d, h, mi, s] = [m[1], m[3], m[4], m[5] ?? 12, m[7] ?? 0, m[8] ?? 0].map(Number);
    const t = new Date(y, mo - 1, d, h, mi, s);
    if (t.getMonth() === mo - 1 && t.getDate() === d && h < 24 && mi < 60 && s < 60 && t.getTime() < mtimeMs + 86_400_000) return t;
  }
  return new Date(mtimeMs);
}

// ---------------- files ----------------
/** Photos and videos in the folder and its subfolders, and how many other files there are. */
export function findFiles(folder: string, extensions: Set<string>): { files: Found[]; other: number } {
  const files: Found[] = [];
  let other = 0;
  const look = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue; // hidden files, and the "._" ones that Apple devices leave
      const file = path.join(dir, e.name);
      if (e.isDirectory()) look(file);
      else if (!e.isFile()) continue;
      else if (!extensions.has(path.extname(e.name).toLowerCase())) other++;
      else { const s = fs.statSync(file); files.push({ file, size: s.size, mtimeMs: s.mtimeMs }); }
    }
  };
  look(folder);
  return { files: files.sort((a, b) => (a.file < b.file ? -1 : 1)), other };
}

const unchanged = (f: Found) => {
  try { const s = fs.statSync(f.file); return s.size === f.size && s.mtimeMs === f.mtimeMs; } catch { return false; }
};

async function sha1(stream: NodeJS.ReadableStream): Promise<string> {
  const h = crypto.createHash('sha1');
  for await (const c of stream) h.update(c as Buffer);
  return h.digest('hex');
}

/** SHA-1 of what is really on the drive: written out first, then read past this computer's memory where that is possible. */
async function sha1OnDrive(file: string): Promise<string> {
  await new Promise<void>((resolve, reject) => {
    spawn('sync', [file], { stdio: 'ignore' }).on('error', reject)
      .on('close', (c) => (c === 0 ? resolve() : reject(new Error('the drive did not confirm the copy'))));
  });
  const p = spawn('dd', [`if=${file}`, 'bs=1M', 'iflag=direct'], { stdio: ['ignore', 'pipe', 'ignore'] });
  const ended = new Promise<number | null>((resolve) => { p.on('error', () => resolve(1)); p.on('close', resolve); });
  const direct = await sha1(p.stdout);
  return (await ended) === 0 ? direct : sha1(fs.createReadStream(file));
}

/** For photos added by the app itself: is each copy in the library, read back from the drive, what it has to be? */
export async function check(job: { data: string; copies: { file: string; sum: string }[] }, say: (good: boolean) => void): Promise<void> {
  for (const c of job.copies) {
    const p = path.posix.normalize(c.file);
    say(p.startsWith('/data/') && await sha1OnDrive(path.join(job.data, p.slice('/data/'.length))).then((s) => s === c.sum, () => false));
  }
}

// ---------------- the job ----------------
export async function run(job: Job, say: (l: Line) => void): Promise<void> {
  const end = { type: 'end' as const, moved: 0, duplicates: 0, other: 0, kept: { unfinished: 0, trashed: 0, different: 0, failed: 0 } };
  const api = async (method: string, p: string, init: RequestInit = {}) => {
    const r = await fetch(`${job.url}/api${p}`, { method, ...init, headers: { Authorization: `Bearer ${job.token}`, ...init.headers } });
    if (!r.ok) throw new Error(`Immich ${method} ${p}: ${r.status} ${(await r.text()).slice(0, 200)}`);
    return r.json() as Promise<any>;
  };

  /** Is the library's file the same as this one? Its path is asked again, because Immich may be moving it. */
  const sameInLibrary = async (id: string, sum: string): Promise<boolean> => {
    for (let i = 0; ; i++) {
      try {
        const { originalPath } = await api('GET', `/assets/${id}`);
        if (!String(originalPath).startsWith('/data/')) return false;
        return (await sha1OnDrive(path.join(job.data, String(originalPath).slice('/data/'.length)))) === sum;
      } catch (e) { if (i >= 2) throw e; await new Promise((r) => setTimeout(r, 1500)); }
    }
  };

  type Now = (state: ItemState, id?: string) => void;

  /** The only place that deletes anything. */
  const remove = async <T>(f: Found, id: string, sum: string, done: T, now: Now): Promise<T | Kept> => {
    now('verifying', id);
    if (!(await sameInLibrary(id, sum))) return 'different';
    if (!unchanged(f)) return 'unfinished';
    fs.unlinkSync(f.file);
    return done;
  };

  const one = async (f: Found, now: Now): Promise<'moved' | 'duplicates' | Kept> => {
    now('checking');
    if (!unchanged(f) || !isComplete(f.file)) return 'unfinished';
    const sum = await sha1(fs.createReadStream(f.file));
    if (!unchanged(f)) return 'unfinished';
    const { results: [known] } = await api('POST', '/assets/bulk-upload-check', {
      body: JSON.stringify({ assets: [{ id: 'x', checksum: sum }] }), headers: { 'Content-Type': 'application/json' },
    });
    if (known.action === 'reject') { // the library has it already, or had it until it was put in the trash
      if (known.reason !== 'duplicate') throw new Error(`Immich refused the file: ${known.reason}`);
      if (known.isTrashed) return 'trashed';
      return remove(f, known.assetId, sum, 'duplicates', now);
    }
    now('copying');
    const form = new FormData();
    const date = dateOf(path.basename(f.file), f.mtimeMs).toISOString();
    form.set('fileCreatedAt', date); form.set('fileModifiedAt', date);
    form.set('filename', path.basename(f.file));
    form.set('assetData', await fs.openAsBlob(f.file), path.basename(f.file));
    const { id, status } = await api('POST', '/assets', { body: form });
    return remove(f, id, sum, status === 'duplicate' ? 'duplicates' : 'moved', now);
  };

  const types = await api('GET', '/server/media-types');
  const { files, other } = findFiles(job.folder, new Set([...types.image, ...types.video]));
  end.other = other;
  say({ type: 'found', files: files.map((f) => ({ name: path.relative(job.folder, f.file), size: f.size, mtimeMs: f.mtimeMs })) });
  if (files.length) {
    await new Promise((r) => setTimeout(r, job.quietMs));
    let done = 0, next = 0, inARow = 0;
    say({ type: 'progress', done, total: files.length });
    await Promise.all([1, 2].map(async () => {
      while (next < files.length && inARow < 5) { // the drive or Immich is gone: no use trying the rest
        const index = next++;
        const now: Now = (state, id) => say({ type: 'item', index, state, id });
        let r: Awaited<ReturnType<typeof one>>;
        try { r = await one(files[index], now); inARow = 0; }
        catch (e: any) { r = 'failed'; inARow++; end.kept.failed++; (end as { error?: string }).error = e.message; }
        if (r === 'moved' || r === 'duplicates') end[r]++;
        else if (r !== 'failed') end.kept[r]++;
        now(r);
        say({ type: 'progress', done: ++done, total: files.length });
      }
    }));
    end.kept.failed += files.length - done; // never got their turn
  }
  say(end);
}
