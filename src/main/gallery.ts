// The gallery (src/renderer/gallery) is part of the app's own window and shows what Immich has.
// Immich's sign-in never reaches that window: it asks for things here, and pictures get the sign-in added on their way out.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Session } from 'electron';

export interface GallerySource { driveId: string; userId: string; url: string; token: string }
export interface Wanted { id: string; name: string }
export type Progress = (p: { kind: 'save'; done: number; total: number; name: string }) => void;

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
/** What a picture or video in the window may load, by itself, with the sign-in added. */
const PICTURES = /^\/api\/(assets\/[\w-]+\/(thumbnail|original|video\/playback)|people\/[\w-]+\/thumbnail)$/;
const MEDIA = new Set(['.jpg', '.jpeg', '.jpe', '.png', '.webp', '.gif', '.heic', '.heif', '.hif', '.avif', '.jxl', '.tif', '.tiff', '.bmp', '.jp2', '.insp', '.psd', '.svg',
  '.dng', '.cr2', '.cr3', '.crw', '.nef', '.nrw', '.arw', '.sr2', '.srf', '.raf', '.orf', '.ori', '.rw2', '.rwl', '.pef', '.srw', '.3fr', '.fff', '.iiq', '.k25', '.kdc', '.mrw', '.x3f', '.erf', '.raw', '.cin', '.cap', '.dcr', '.ari',
  '.mp4', '.mov', '.m4v', '.avi', '.mkv', '.webm', '.3gp', '.3gpp', '.mts', '.m2ts', '.m2t', '.ts', '.mpg', '.mpeg', '.mpe', '.wmv', '.flv', '.vob', '.insv', '.mxf']);
export const isMedia = (file: string) => MEDIA.has(path.extname(file).toLowerCase());

/** A name every system accepts, and that is not in the folder yet: nothing the user has is ever overwritten. */
export function freeName(folder: string, name: string, exists: (p: string) => boolean = fs.existsSync): string {
  const clean = path.basename(name).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '') || 'photo';
  const ext = path.extname(clean), stem = clean.slice(0, clean.length - ext.length);
  for (let n = 1; ; n++) {
    const file = path.join(folder, n === 1 ? clean : `${stem} (${n})${ext}`);
    if (!exists(file)) return file;
  }
}

export class Gallery {
  source: GallerySource | null = null;

  /** Adds the sign-in to the pictures of the open profile, and to nothing else. */
  attach(ses: Session) {
    const ours = (u: string) => {
      if (!this.source) return false;
      const url = new URL(u);
      return url.origin === new URL(this.source.url).origin && PICTURES.test(url.pathname);
    };
    const filter = { urls: ['http://127.0.0.1/*', 'http://127.0.0.1:*/*'] };
    ses.webRequest.onBeforeSendHeaders(filter, (d, done) => {
      if (d.method !== 'GET' || !ours(d.url)) return done({});
      done({ requestHeaders: { ...d.requestHeaders, Authorization: `Bearer ${this.source!.token}` } });
    });
    ses.webRequest.onHeadersReceived(filter, (d, done) => {
      if (!ours(d.url)) return done({});
      const responseHeaders = Object.fromEntries(Object.entries(d.responseHeaders || {}).filter(([k]) => !/^cross-origin-/i.test(k)));
      done({ responseHeaders: { ...responseHeaders, 'Cross-Origin-Resource-Policy': ['cross-origin'] } });
    });
  }

  private need(): GallerySource {
    if (!this.source) throw new Error('No profile is open.');
    return this.source;
  }

  private async send(src: GallerySource, method: string, where: string, body?: BodyInit, headers: Record<string, string> = {}) {
    const url = new URL(src.url + '/api' + where);
    if (!where.startsWith('/') || url.origin !== new URL(src.url).origin || !url.pathname.startsWith('/api/')) throw new Error('Not an address of this library.');
    const r = await fetch(url, { method, body, headers: { ...headers, Authorization: `Bearer ${src.token}` } });
    if (r.ok) return r;
    let why = r.statusText;
    try { const j: any = await r.json(); why = [j.message].flat().join(', ') || why; } catch { /* no reason given */ }
    throw Object.assign(new Error(why), { code: String(r.status) });
  }

  async api(method: string, where: string, body?: unknown): Promise<unknown> {
    if (!METHODS.includes(method)) throw new Error('Unknown request.');
    const r = await this.send(this.need(), method, where, body === undefined ? undefined : JSON.stringify(body), body === undefined ? {} : { 'Content-Type': 'application/json' });
    const text = await r.text();
    return text ? JSON.parse(text) : null;
  }

  /** Copies originals into a folder of this computer. A copy that stops halfway is not left behind. */
  async save(items: Wanted[], folder: string, onProgress: Progress): Promise<number> {
    const src = this.need();
    for (const [i, item] of items.entries()) {
      onProgress({ kind: 'save', done: i, total: items.length, name: item.name });
      const r = await this.send(src, 'GET', `/assets/${encodeURIComponent(item.id)}/original`);
      const file = freeName(folder, item.name);
      try { await pipeline(Readable.fromWeb(r.body as any), fs.createWriteStream(file, { flags: 'wx' })); }
      catch (e: any) { if (e.code !== 'EEXIST') fs.rmSync(file, { force: true }); throw e; }
    }
    onProgress({ kind: 'save', done: items.length, total: items.length, name: '' });
    return items.length;
  }
}
