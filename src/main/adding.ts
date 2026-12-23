// Adding photos: copies files from a source into the open profile. An original is only removed when the user
// asked for it, and only after its copy in the library was read back from the drive and is the same.
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { dateOf, isComplete } from '../importer/run';
import type { Entry, Source } from './sources';

/** A copy to compare: where Immich keeps it, and what it has to be. */
export interface Copy { file: string; sum: string }
export interface Target {
  url: string; token: string;
  /** Which of these copies are good? Reads them from the drive itself. */
  check?: (copies: Copy[]) => Promise<boolean[]>;
}
export interface AddResult { added: string[]; known: string[]; trashed: number; unfinished: number; removed: number; notRemoved: number; failed: { name: string; why: string }[] }
export interface AddOptions {
  remove: boolean;
  /** for folders that are looked at by themselves: a file that is still being written waits for the next time */
  careful: boolean;
  /** folder for files on their way from another place */
  tmp: string;
  signal: AbortSignal;
  onProgress: (done: number, total: number, name: string) => void;
  /** this file needs no other look */
  onDone: (f: Entry, id: string | null) => void;
}

const DAY = 86_400_000;
const CHECK_EVERY = 50;

async function api(t: Target, method: string, where: string, body?: BodyInit, headers: Record<string, string> = {}, signal?: AbortSignal): Promise<any> {
  const r = await fetch(`${t.url}/api${where}`, { method, body, headers: { ...headers, Authorization: `Bearer ${t.token}` }, signal });
  const text = await r.text();
  let j: any = null;
  try { j = text ? JSON.parse(text) : null; } catch { /* not for us */ }
  if (!r.ok) throw new Error([j?.message].flat().filter(Boolean).join(', ') || r.statusText || `error ${r.status}`);
  return j;
}
const json = (v: unknown): [string, Record<string, string>] => [JSON.stringify(v), { 'Content-Type': 'application/json' }];

export const addToAlbum = (t: Target, album: string, ids: string[]) => api(t, 'PUT', `/albums/${encodeURIComponent(album)}/assets`, ...json({ ids }));

const same = (a: Entry, b: Entry | null) => !!b && a.size === b.size && Math.abs(a.mtimeMs - b.mtimeMs) < 1000; // some places only keep whole seconds

export async function addFiles(src: Source, files: Entry[], target: Target, o: AddOptions): Promise<AddResult> {
  const out: AddResult = { added: [], known: [], trashed: 0, unfinished: 0, removed: 0, notRemoved: 0, failed: [] };
  let toRemove: { f: Entry; id: string; sum: string }[] = [];

  const removeChecked = async () => {
    const batch = toRemove; toRemove = [];
    if (!batch.length) return;
    let good: boolean[] = batch.map(() => false);
    for (let i = 0; i < 3 && target.check && !o.signal.aborted; i++) { // Immich may be moving a new file to its place
      const left = batch.flatMap((_, n) => (good[n] ? [] : [n]));
      if (!left.length) break;
      if (i) await new Promise((r) => setTimeout(r, 2000));
      try {
        const copies = await Promise.all(left.map(async (n) => ({ file: String((await api(target, 'GET', `/assets/${batch[n].id}`)).originalPath), sum: batch[n].sum })));
        (await target.check(copies)).forEach((ok, k) => { good[left[k]] = ok; });
      } catch (e) { console.error('checking copies', e); }
    }
    for (const [n, { f, id }] of batch.entries()) {
      try {
        if (!good[n] || !same(f, await src.stat(f.path))) throw new Error('kept');
        await src.remove(f.path); out.removed++; o.onDone(f, id);
      } catch { out.notRemoved++; }
    }
  };

  const one = async (f: Entry) => {
    const here = src.local ? f.path : path.join(o.tmp, crypto.randomUUID() + path.extname(f.name).toLowerCase());
    try {
      const hash = crypto.createHash('sha1');
      let size = 0;
      const count = new Transform({ transform(c, _e, done) { hash.update(c); size += c.length; done(null, c); } });
      const from = await src.read(f.path, undefined, o.signal);
      if (src.local) { for await (const c of from) { hash.update(c); size += c.length; } }
      else await pipeline(from, count, fs.createWriteStream(here, { flags: 'wx' }), { signal: o.signal });
      const sum = hash.digest('hex');
      if (size !== f.size || (o.careful && !same(f, await src.stat(f.path)))) { if (o.careful) { out.unfinished++; return; } throw new Error(size < f.size ? 'it did not arrive completely' : 'it is still changing'); }
      if (o.careful && Date.now() - f.mtimeMs < DAY && !isComplete(here)) { out.unfinished++; return; } // an old file that looks cut off will not get better
      const { results: [known] } = await api(target, 'POST', '/assets/bulk-upload-check', ...json({ assets: [{ id: 'x', checksum: sum }] }), o.signal);
      let id: string;
      if (known.action === 'reject') {
        if (known.reason !== 'duplicate') throw new Error('not a photo or video that Immich knows');
        if (known.isTrashed) { out.trashed++; o.onDone(f, null); return; }
        id = known.assetId; out.known.push(id);
      } else {
        const form = new FormData(), date = dateOf(f.name, f.mtimeMs || Date.now()).toISOString();
        form.set('fileCreatedAt', date); form.set('fileModifiedAt', date); form.set('filename', f.name);
        form.set('assetData', await fs.openAsBlob(here), f.name);
        const r = await api(target, 'POST', '/assets', form, { 'x-immich-checksum': sum }, o.signal);
        id = r.id; (r.status === 'duplicate' ? out.known : out.added).push(id);
      }
      if (o.remove) toRemove.push({ f, id, sum }); else o.onDone(f, id);
    } finally { if (!src.local) await fs.promises.rm(here, { force: true }); }
  };

  if (!src.local) await fs.promises.mkdir(o.tmp, { recursive: true });
  let next = 0, done = 0, inARow = 0;
  await Promise.all([1, 2, 3].map(async () => {
    while (next < files.length && !o.signal.aborted) {
      const f = files[next++];
      o.onProgress(done, files.length, f.name);
      try {
        if (inARow >= 8) throw new Error('not tried, because the ones before it failed'); // the place or the drive is gone
        await one(f); inARow = 0;
      } catch (e: any) { if (o.signal.aborted) return; inARow++; out.failed.push({ name: f.name, why: e.message }); }
      o.onProgress(++done, files.length, f.name);
      if (toRemove.length >= CHECK_EVERY) await removeChecked();
    }
  }));
  await removeChecked();
  return out;
}

const n = (count: number, one: string, many: string) => `${count.toLocaleString('en')} ${count === 1 ? one : many}`;
/** What to tell the user at the end. */
export function summary(r: AddResult, stopped = false): string {
  const f = r.failed;
  return [stopped ? 'Stopped.' : '',
    r.added.length ? `${n(r.added.length, 'item', 'items')} added.` : '',
    r.known.length ? `${n(r.known.length, 'was', 'were')} already here.` : '',
    r.trashed ? `${n(r.trashed, 'is', 'are')} in your trash and ${r.trashed === 1 ? 'was' : 'were'} left out.` : '',
    r.unfinished ? `${n(r.unfinished, 'is', 'are')} still being written.` : '',
    r.removed ? `${n(r.removed, 'original', 'originals')} deleted after copying.` : '',
    r.notRemoved ? `${n(r.notRemoved, 'original', 'originals')} kept, because the copy could not be checked.` : '',
    f.length ? `${f.length} could not be added: ${f.slice(0, 3).map((x) => `${x.name} (${x.why})`).join(', ')}${f.length > 3 ? '…' : ''}` : '',
  ].filter(Boolean).join(' ') || 'No photos or videos found there.';
}
