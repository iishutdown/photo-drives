// Where photos can be added from: this computer, or a place in storage.ts. Both look the same from here on.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Readable } from 'node:stream';
import { isMedia } from './gallery';
import type { Place, RemoteEntry, Storage } from './storage';

export interface Entry { path: string; name: string; dir: boolean; size: number; mtimeMs: number }
export interface Source {
  /** '' is where to begin */
  list(dir: string, signal?: AbortSignal): Promise<Entry[]>;
  stat(file: string): Promise<Entry | null>;
  read(file: string, bytes?: number, signal?: AbortSignal): Promise<Readable>;
  remove(file: string): Promise<void>;
  /** the folder something is in, '' at the top */
  parent(p: string): string;
  /** set when the files are on this computer already */
  local?: true;
}

/** `starts` are the places shown first. */
export class LocalSource implements Source {
  readonly local = true;
  constructor(private starts: () => { path: string; name: string }[] = () => []) {}
  async list(dir: string): Promise<Entry[]> {
    if (!dir) return this.starts().map((s) => ({ ...s, dir: true, size: 0, mtimeMs: 0 }));
    const out: Entry[] = [];
    for (const e of await fs.promises.readdir(dir, { withFileTypes: true })) { // links are left out: they can lead in circles
      const p = path.join(dir, e.name);
      if (e.isDirectory()) out.push({ path: p, name: e.name, dir: true, size: 0, mtimeMs: 0 });
      else if (e.isFile()) { const s = await fs.promises.stat(p).catch(() => null); if (s) out.push({ path: p, name: e.name, dir: false, size: s.size, mtimeMs: s.mtimeMs }); }
    }
    return out;
  }
  async stat(file: string): Promise<Entry | null> {
    try { const s = await fs.promises.lstat(file); return s.isDirectory() || s.isFile() ? { path: file, name: path.basename(file), dir: s.isDirectory(), size: s.size, mtimeMs: s.mtimeMs } : null; }
    catch (e: any) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null; throw e; }
  }
  async read(file: string, bytes?: number, signal?: AbortSignal) { return fs.createReadStream(file, { signal, ...(bytes ? { end: bytes - 1 } : {}) }); }
  async remove(file: string) { await fs.promises.unlink(file); }
  parent(p: string) { const up = path.dirname(p); return up === p ? '' : up; }
}

/** Pictures, Downloads and so on, and every drive that is plugged in. */
export function computerPlaces(folder: (name: 'pictures' | 'videos' | 'downloads' | 'desktop' | 'documents' | 'home') => string): { path: string; name: string }[] {
  const out: { path: string; name: string }[] = [];
  const add = (p: string, name: string) => { if (p && !out.some((x) => x.path === p) && fs.existsSync(p)) out.push({ path: p, name }); };
  for (const [k, name] of [['pictures', 'Pictures'], ['videos', 'Videos'], ['downloads', 'Downloads'], ['desktop', 'Desktop'], ['documents', 'Documents'], ['home', 'Home Folder']] as const) {
    try { const p = folder(k); if (k === 'home' || p !== folder('home')) add(p, name); } catch { /* this computer has none */ }
  }
  if (process.platform === 'win32') for (const l of 'CDEFGHIJKLMNOPQRSTUVWXYZ') add(`${l}:\\`, `Drive ${l}:`);
  else for (const root of [`/media/${os.userInfo().username}`, `/run/media/${os.userInfo().username}`, '/mnt']) {
    try { for (const e of fs.readdirSync(root, { withFileTypes: true })) if (e.isDirectory()) add(path.join(root, e.name), e.name); } catch { /* nothing there */ }
  }
  return out;
}

export class RemoteSource implements Source {
  constructor(private storage: Storage, private place: Place, private password: string) {}
  private entry = (dir: string, e: RemoteEntry): Entry => ({ path: dir ? `${dir}/${e.Name}` : e.Name, name: e.Name, dir: e.IsDir, size: Math.max(0, e.Size), mtimeMs: Date.parse(e.ModTime) || 0 });
  async list(dir: string, signal?: AbortSignal) { return (await this.storage.list(this.place, this.password, dir, signal)).map((e) => this.entry(dir, e)); }
  async stat(file: string) { const e = await this.storage.stat(this.place, this.password, file); return e && this.entry(this.parent(file), e); }
  async read(file: string, bytes?: number, signal?: AbortSignal) { return Readable.fromWeb(await this.storage.read(this.place, this.password, file, bytes, signal) as any); }
  remove(file: string) { return this.storage.remove(this.place, this.password, file); }
  parent(p: string) { return p.split('/').slice(0, -1).join('/'); }
}

/** Hidden things, and folders that only hold what a system made or threw away. */
export const isHidden = (name: string) => /^[.~]/.test(name) || /^(\$RECYCLE\.BIN|System Volume Information|lost\+found|@eaDir|#recycle|#snapshot)$/i.test(name);

/** What to show of a folder: folders first, then photos and videos. */
export function tidy(list: Entry[]): Entry[] {
  return list.filter((e) => !isHidden(e.name) && (e.dir || isMedia(e.name)))
    .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, undefined, { numeric: true }));
}

/** Immich puts this file in each of its folders. Its own files must never be taken for photos to add, or to remove afterwards. */
const LIBRARY_MARK = '.immich';
async function insideLibrary(src: Source, p: string): Promise<boolean> {
  for (let dir = p; dir; dir = src.parent(dir)) {
    const mark = src.local ? path.join(dir, LIBRARY_MARK) : `${dir}/${LIBRARY_MARK}`;
    if (await src.stat(mark)) return true; // an error is not a no
  }
  return false;
}

export interface Scan { files: Entry[]; folders: number; other: number; unreadable: number; libraries: number }

/** Every photo and video in these files and folders, however deep. */
export async function scan(src: Source, picked: string[], onProgress: (s: Scan) => void = () => undefined, signal?: AbortSignal): Promise<Scan> {
  const out: Scan = { files: [], folders: 0, other: 0, unreadable: 0, libraries: 0 };
  const seen = new Set<string>();
  const take = (e: Entry) => { if (seen.has(e.path)) return; seen.add(e.path); if (isMedia(e.name)) out.files.push(e); else out.other++; };
  const queue: string[] = [];
  for (const p of picked) {
    const e = await src.stat(p);
    if (!e && src.local) throw new Error('That folder is not there any more.');
    const dir = !e || e.dir; // some storage has no answer for the top of a share
    if (await insideLibrary(src, dir ? p : src.parent(p))) out.libraries++;
    else if (dir) queue.push(p);
    else take(e);
  }
  const roots = new Set(queue);
  let inARow = 0;
  const look = async (dir: string) => {
    let list: Entry[];
    try { list = await src.list(dir, signal); inARow = 0; }
    catch (e) { if (signal?.aborted || roots.has(dir) || ++inARow > 5) throw e; out.unreadable++; return; }
    if (list.some((e) => e.name === LIBRARY_MARK)) { out.libraries++; return; }
    if (!roots.has(dir)) out.folders++;
    for (const e of list) if (!isHidden(e.name)) { if (e.dir) queue.push(e.path); else take(e); }
    onProgress(out);
  };
  const busy = new Set<Promise<void>>();
  while (queue.length || busy.size) {
    signal?.throwIfAborted();
    while (queue.length && busy.size < 4) { const p: Promise<void> = look(queue.shift()!).finally(() => busy.delete(p)); busy.add(p); p.catch(() => undefined); }
    await Promise.race(busy);
  }
  out.files.sort((a, b) => (a.path < b.path ? -1 : 1));
  return out;
}

/** The small picture cameras and phones hide in a JPEG, and how it has to be turned. */
export function embeddedThumb(b: Buffer): { data: Buffer; turn: number } | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  for (let at = 2; at + 10 < b.length && b[at] === 0xff; at += 2 + b.readUInt16BE(at + 2)) {
    if (b[at + 1] === 0xda) return null;
    if (b[at + 1] !== 0xe1 || b.toString('latin1', at + 4, at + 10) !== 'Exif\0\0') continue;
    const t = b.subarray(at + 10, Math.min(b.length, at + 2 + b.readUInt16BE(at + 2)));
    const le = t.toString('latin1', 0, 2) === 'II';
    try {
      const u16 = (o: number) => (le ? t.readUInt16LE(o) : t.readUInt16BE(o)), u32 = (o: number) => (le ? t.readUInt32LE(o) : t.readUInt32BE(o));
      const tags = (o: number) => { const n = u16(o), m = new Map<number, number>(); for (let i = 0; i < n; i++) { const e = o + 2 + i * 12; m.set(u16(e), u16(e + 2) === 3 ? u16(e + 8) : u32(e + 8)); } return { m, next: u32(o + 2 + n * 12) }; };
      const first = tags(u32(4));
      if (!first.next) return null;
      const second = tags(first.next).m, from = second.get(0x201), size = second.get(0x202);
      const data = from && size ? t.subarray(from, from + size) : null;
      return data && data.length === size && data[0] === 0xff && data[1] === 0xd8 ? { data, turn: ({ 3: 180, 6: 90, 8: 270 } as Record<number, number>)[first.m.get(0x112) || 1] || 0 } : null;
    } catch { return null; }
  }
  return null;
}

const SHOWABLE: Record<string, string> = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif' };
export async function preview(src: Source, file: string, size: number): Promise<{ src: string; turn: number } | null> {
  const mime = SHOWABLE[path.extname(file).toLowerCase()];
  if (!mime) return null;
  const read = async (bytes?: number) => { const parts: Buffer[] = []; for await (const c of await src.read(file, bytes)) parts.push(Buffer.from(c)); return Buffer.concat(parts); };
  if (mime === 'image/jpeg') {
    const t = embeddedThumb(await read(Math.min(size, 128 * 1024) || undefined));
    if (t) return { src: `data:image/jpeg;base64,${t.data.toString('base64')}`, turn: t.turn };
  }
  if (size > (src.local ? 20 : 3) * 1024 * 1024) return null; // not worth the wait for a small picture
  return { src: `data:${mime};base64,${(await read()).toString('base64')}`, turn: 0 };
}
