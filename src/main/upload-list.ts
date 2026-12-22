// The list behind "Phone uploads": every photo and video seen in the folder and how it is doing.
// What was moved is remembered on this computer, so it can still be looked up later.
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ItemState, Line } from '../importer/run';

export interface UploadItem { key: string; name: string; size: number; state: ItemState; at: number; id?: string }
export interface UploadList { items: UploadItem[]; more: number; counts: { waiting: number; done: number; kept: number } }

const REMEMBER = 300, SHOW = 500;
export const isDone = (s: ItemState) => s === 'moved' || s === 'duplicates';
const isWaiting = (s: ItemState) => s === 'found' || s === 'checking' || s === 'copying' || s === 'verifying';
/** What is happening comes first, then what needs a look, then what is next, then what is done. */
const rank = (s: ItemState) => (s === 'found' ? 2 : isWaiting(s) ? 0 : isDone(s) ? 3 : 1);

export class Uploads {
  private items = new Map<string, UploadItem>();
  private now: string[] = []; // keys of the files of this run, in the order run.ts counts them

  constructor(private file: string) {
    try { for (const i of JSON.parse(fs.readFileSync(file, 'utf8'))) if (typeof i.key === 'string' && isDone(i.state)) this.items.set(i.key, i); } catch { /* nothing yet */ }
  }

  /** Takes a line from the import. */
  take(l: Line) {
    const at = Date.now();
    if (l.type === 'found') {
      for (const [k, i] of this.items) if (!isDone(i.state)) this.items.delete(k); // it is found again if it is still there
      this.now = l.files.map((f) => {
        const base = `${f.name}|${f.size}|${f.mtimeMs}`;
        this.items.delete(base);
        this.items.set(base, { key: base, name: f.name, size: f.size, state: 'found', at });
        return base;
      });
    } else if (l.type === 'item') {
      const i = this.items.get(this.now[l.index]);
      if (i) Object.assign(i, { state: l.state, at }, l.id ? { id: l.id } : {});
    }
  }

  /** The run is over, well or not: what it did not get to is still in the folder. */
  finish() {
    for (const i of this.items.values()) if (isWaiting(i.state)) i.state = 'failed';
    const done = [...this.items.values()].filter((i) => isDone(i.state)).sort((a, b) => b.at - a.at);
    for (const i of done.splice(REMEMBER)) this.items.delete(i.key);
    this.save(done);
  }

  /** Forgets what was moved. Only the list changes: no photo is touched, and what is still in the folder stays listed. */
  clearHistory() {
    for (const [k, i] of this.items) if (isDone(i.state)) this.items.delete(k);
    this.save([]);
  }

  private save(done: UploadItem[]) {
    try { fs.mkdirSync(path.dirname(this.file), { recursive: true }); fs.writeFileSync(this.file, JSON.stringify(done)); } catch (e) { console.error('upload list', e); }
  }

  has(id: string) { return [...this.items.values()].some((i) => i.id === id); }

  list(): UploadList {
    const all = [...this.items.values()].map((i) => ({ ...i }));
    const count = (f: (s: ItemState) => boolean) => all.filter((i) => f(i.state)).length;
    const counts = { waiting: count(isWaiting), done: count(isDone), kept: count((s) => !isWaiting(s) && !isDone(s)) };
    all.sort((a, b) => rank(a.state) - rank(b.state) || (isDone(a.state) ? b.at - a.at : 0) || (a.key < b.key ? -1 : 1));
    return { items: all.slice(0, SHOW), more: Math.max(0, all.length - SHOW), counts };
  }
}
