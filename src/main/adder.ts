// Behind the "Add Photos" button: the places to add from, one job at a time, and the folders whose new photos
// are added by themselves. The copying is in adding.ts, the places are in sources.ts and storage.ts.
import * as crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { AddResult, Target, addFiles, addToAlbum, summary } from './adding';
import type { Gallery } from './gallery';
import type { Library } from './library';
import { NetError, parseAddress } from './network';
import type { SecretStore } from './secrets';
import { Entry, LocalSource, RemoteSource, Scan, Source, preview, scan, tidy } from './sources';
import { Place, Storage, findWebdav, sftpAddress, webAddress } from './storage';
import { dataRoot, driveDir, saveConfig } from './store';

const HERE = 'computer';

/** A folder that is looked at while its drive is open. */
export interface Watched {
  id: string; place: string; path: string; name: string; userId: string; remove: boolean; on: boolean;
  last?: { at: number; added: number; note: string; ok: boolean };
}
/** What a watched folder had already, and the last ones that were added. */
interface Memory { seen: string[]; recent: { name: string; id: string; at: number }[] }

export interface AddState { running: boolean; done: number; total: number; name: string }

const VIDEO = /\.(mp4|mov|m4v|avi|mkv|webm|3gpp?|mts|m2ts|m2t|ts|mpe?g|mpe|wmv|flv|vob|insv|mxf)$/i;
const keyOf = (f: Entry) => `${f.path}|${f.size}|${Math.round(f.mtimeMs / 1000)}`;

export class Adder extends EventEmitter {
  state: AddState = { running: false, done: 0, total: 0, name: '' };
  private job: { stop: AbortController; driveId: string; ended: Promise<unknown> } | null = null;
  private watching = new Map<string, { stop: AbortController; ended: Promise<unknown> }>(); // by drive id
  private scanning: AbortController | null = null;
  private scanned: { place: string; picked: { path: string; name: string; dir: boolean }[]; found: Scan; id: string } | null = null;
  private tries = new Map<string, number>(); // files that would not go, so they are not fetched forever

  constructor(private lib: Library, private gallery: Gallery, private secrets: SecretStore, private storage: Storage, private starts: () => { path: string; name: string }[]) {
    super();
    fs.rmSync(this.tmp, { recursive: true, force: true }); // left behind by a crash
    lib.beforeClose = (id) => this.stopFor(id);
    lib.lookAround = (id) => this.lookAround(id);
  }
  private get tmp() { return path.join(dataRoot(), 'arriving'); }

  // ---------------- places ----------------
  private place(id: string): Place {
    const p = this.lib.cfg.places[id];
    if (!p) throw new Error('This storage was removed. Connect to it again.');
    return p;
  }
  private source(id: string): Source {
    if (id === HERE) return new LocalSource(this.starts);
    const p = this.place(id);
    return new RemoteSource(this.storage, p, this.secrets.get(`place:${id}`) || '');
  }

  /** Storage on the internet that was used before. */
  saved() { return Object.values(this.lib.cfg.places).filter((p) => p.kind !== 'smb').map((p) => ({ id: p.id, name: p.name, address: p.address, kind: p.kind })); }

  /** Connects, and keeps the place only if that works. */
  async connect(kind: Place['kind'], f: Record<string, string>): Promise<{ id: string; name: string }> {
    const t = (k: string) => String(f[k] || '').trim(), password = String(f.password || '');
    let p: Place;
    if (kind === 'smb') {
      const a = parseAddress(t('address')), id = `smb:${a.host.toLowerCase()}`, old = this.lib.cfg.places[id];
      const known = !t('user') && !password && !!old; // the sign-in that worked before
      p = { id, kind, address: a.host, name: t('name') || old?.name || a.host, user: known ? old.user : t('user') || a.user };
      if (known) return this.keep(p, this.secrets.get(`place:${id}`) || '');
    } else if (kind === 'webdav') {
      const w = await findWebdav(t('address'));
      p = { id: '', kind, ...w, name: t('name') || new URL(w.address).hostname, user: t('user') };
    } else if (kind === 'sftp') {
      const a = sftpAddress(t('address'));
      p = { id: '', kind, address: a.address, port: a.port, name: t('name') || a.address, user: t('user') || a.user };
    } else if (kind === 's3') {
      const u = webAddress(t('address'));
      p = { id: '', kind, address: u.origin, name: t('name') || u.hostname, user: t('user'), region: t('region'), bucket: t('bucket').replace(/^\/+|\/+$/g, '') };
    } else throw new Error('Unknown kind of storage.');
    if (kind !== 'smb' && !(p.user && password)) throw new NetError('AUTH', kind === 's3' ? 'Fill in the access key and the secret key.' : 'Fill in the user name and the password.');
    if (!p.id) p.id = this.lib.cfg && Object.values(this.lib.cfg.places).find((x) => x.kind === p.kind && x.address === p.address && x.port === p.port && x.user === p.user && (x.bucket || '') === (p.bucket || ''))?.id || `${kind}:${crypto.randomUUID().slice(0, 8)}`;
    return this.keep(p, password);
  }

  private async keep(p: Place, password: string) {
    const old = this.lib.cfg.places[p.id];
    if (old?.hostKeys) p.hostKeys = old.hostKeys;
    await this.storage.list(p, password, ''); // fails if it can't be reached or the sign-in is wrong
    if (p.kind === 'sftp' && !p.hostKeys) p.hostKeys = await this.storage.hostKeys(p, password);
    this.secrets.set(`place:${p.id}`, password);
    this.lib.cfg.places[p.id] = p; saveConfig(this.lib.cfg);
    return { id: p.id, name: p.name };
  }

  forget(id: string) {
    for (const d of Object.values(this.lib.cfg.drives)) if (d.watched?.some((w) => w.place === id)) throw new Error('New photos are still added from this storage by themselves. Remove its folder under "Added automatically" first.');
    delete this.lib.cfg.places[id]; saveConfig(this.lib.cfg);
    this.secrets.set(`place:${id}`, '');
  }

  // ---------------- looking around ----------------
  async list(place: string, dir: string) {
    const all = await this.source(place).list(dir);
    if (all.some((e) => e.name === '.immich')) return { entries: [], library: true };
    return { entries: dir || place !== HERE ? tidy(all) : all, library: false }; // the first places come in a useful order
  }
  thumb(place: string, file: string, size: number) { return preview(this.source(place), file, size).catch(() => null); }

  async scan(place: string, picked: { path: string; name: string; dir: boolean }[]) {
    this.stopScan();
    const stop = this.scanning = new AbortController();
    const kinds = (s: Scan) => { const videos = s.files.filter((f) => VIDEO.test(f.name)).length; return { photos: s.files.length - videos, videos, folders: s.folders }; };
    let told = 0;
    const found = await scan(this.source(place), picked.map((p) => p.path), (s) => { if (Date.now() - told > 200) { told = Date.now(); this.emit('scan', kinds(s)); } }, stop.signal);
    this.scanned = { place, picked, found, id: crypto.randomUUID() };
    const pics = found.files.filter((f) => /\.(jpe?g|png|webp)$/i.test(f.name)), step = Math.max(1, Math.floor(pics.length / 5));
    return { id: this.scanned.id, ...kinds(found), bytes: found.files.reduce((a, f) => a + f.size, 0), unreadable: found.unreadable, libraries: found.libraries,
      samples: pics.filter((_, i) => i % step === 0).slice(0, 5).map((f) => ({ path: f.path, size: f.size })) };
  }
  stopScan() { this.scanning?.abort(); this.scanning = null; }

  // ---------------- adding ----------------
  /** Starts adding what the last scan found. It goes on while the user does other things. */
  start(id: string, o: { keep?: boolean; remove?: boolean; album?: string | null }) {
    const s = this.scanned, who = this.gallery.source;
    if (!s || s.id !== id) throw new Error('Choose the photos again.');
    if (!who) throw new Error('No profile is open.');
    if (this.job) throw new Error('Photos are still being added. Wait until that is done.');
    this.scanned = null;
    const drive = this.lib.cfg.drives[who.driveId], watched: Watched[] = [];
    if (o.keep && drive) for (const p of s.picked.filter((x) => x.dir)) {
      const same = drive.watched?.find((w) => w.place === s.place && w.path === p.path && w.userId === who.userId);
      const w = Object.assign(same || { id: crypto.randomUUID().slice(0, 8), place: s.place, path: p.path, name: p.name, userId: who.userId }, { remove: !!o.remove, on: true }) as Watched;
      if (!same) (drive.watched ||= []).push(w);
      watched.push(w);
    }
    if (watched.length) { saveConfig(this.lib.cfg); this.emit('auto'); }
    this.begin(who, s.place, s.found.files, !!o.remove, o.album || null, watched);
  }

  /** Files dropped on the window. */
  async drop(paths: string[], album: string | null) {
    if (this.job) throw new Error('Photos are still being added. Wait until that is done.');
    const who = this.gallery.source;
    if (!who) throw new Error('No profile is open.');
    const found = await scan(new LocalSource(), paths);
    if (this.job) throw new Error('Photos are still being added. Wait until that is done.');
    if (!found.files.length) throw new Error(found.libraries ? 'That folder is a photo library already. Nothing was added.' : 'No photos or videos found there.');
    this.begin(who, HERE, found.files, false, album, []);
  }

  private begin(who: { driveId: string; userId: string; url: string; token: string }, place: string, files: Entry[], remove: boolean, album: string | null, watched: Watched[]) {
    const stop = new AbortController();
    const inside = (w: Watched, f: Entry) => { for (let p = f.path; p; p = this.source(place).parent(p)) if (p === w.path) return true; return false; };
    const memories = watched.map((w) => ({ w, m: this.memory(who.driveId, w.id), count: 0 }));
    this.show({ running: true, done: 0, total: files.length, name: '' });
    const ended = (async () => {
      let r: AddResult | null = null, text: string;
      try {
        const target = await this.lib.signIn(who.driveId, who.userId); // its own sign-in: the profile can be closed meanwhile
        try {
          r = await addFiles(this.source(place), files, target, { remove, careful: false, tmp: this.tmp, signal: stop.signal,
            onProgress: (done, total, name) => this.show({ running: true, done, total, name }),
            onDone: (f, id) => { for (const x of memories) if (inside(x.w, f)) { this.note(x.m, f, id); x.count++; } } });
          const ids = [...new Set([...r.added, ...r.known])];
          if (album && ids.length) await addToAlbum(target, album, ids);
        } finally { await target.done().catch(() => undefined); }
        text = summary(r, stop.signal.aborted);
        for (const { w, m, count } of memories) { this.save(who.driveId, w.id, m); w.last = { at: Date.now(), added: count, note: '', ok: true }; }
        if (memories.length) saveConfig(this.lib.cfg);
      } catch (e: any) { console.error('adding', e); text = `Adding stopped: ${e.message}`; }
      this.job = null;
      this.show({ running: false, done: 0, total: 0, name: '' });
      this.emit('added', { text, driveId: who.driveId, userId: who.userId, count: r?.added.length || 0, album, problems: !!r?.failed.length || !r });
    })();
    this.job = { stop, driveId: who.driveId, ended };
  }

  private told = 0;
  private show(s: AddState) {
    const quiet = s.running && this.state.running && s.done < s.total && Date.now() - this.told < 150;
    this.state = s;
    if (!quiet) { this.told = Date.now(); this.emit('state', s); }
  }

  stop() { this.job?.stop.abort(); }
  private async stopFor(driveId: string) {
    const all = [this.job?.driveId === driveId ? this.job : null, this.watching.get(driveId)].filter((x) => !!x);
    all.forEach((x) => x!.stop.abort());
    await Promise.race([Promise.all(all.map((x) => x!.ended)), new Promise((r) => setTimeout(r, 20_000))]);
  }

  // ---------------- folders whose new photos are added by themselves ----------------
  private memoryFile(driveId: string, id: string) { return path.join(driveDir(driveId), `watched-${id}.json`); }
  private memory(driveId: string, id: string) {
    let v: Memory = { seen: [], recent: [] };
    try { v = JSON.parse(fs.readFileSync(this.memoryFile(driveId, id), 'utf8')); } catch { /* nothing yet */ }
    return { seen: new Set(v.seen), recent: v.recent };
  }
  private note(m: { seen: Set<string>; recent: Memory['recent'] }, f: Entry, id: string | null) {
    m.seen.add(keyOf(f));
    if (id) { m.recent.unshift({ name: f.name, id, at: Date.now() }); m.recent.length = Math.min(m.recent.length, 200); }
  }
  private save(driveId: string, id: string, m: { seen: Set<string>; recent: Memory['recent'] }) {
    if (!this.lib.cfg.drives[driveId]?.watched?.some((w) => w.id === id)) return; // it was removed meanwhile
    const file = this.memoryFile(driveId, id);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify({ seen: [...m.seen], recent: m.recent })); fs.renameSync(file + '.tmp', file);
  }

  /** The folders of the open profile. */
  automatic() {
    const who = this.gallery.source; if (!who) return [];
    return (this.lib.cfg.drives[who.driveId]?.watched || []).filter((w) => w.userId === who.userId)
      .map((w) => ({ ...w, where: w.place === HERE ? 'On your computer' : `On ${this.lib.cfg.places[w.place]?.name || 'a storage that was removed'}`, busy: this.watching.has(who.driveId) }));
  }
  private mine(id: string) {
    const who = this.gallery.source, w = who && this.lib.cfg.drives[who.driveId]?.watched?.find((x) => x.id === id && x.userId === who.userId);
    if (!who || !w) throw new Error('This folder was removed.');
    return { driveId: who.driveId, w };
  }
  recent(id: string) { const { driveId } = this.mine(id); return this.memory(driveId, id).recent; }
  set(id: string, on: boolean) { const { driveId, w } = this.mine(id); w.on = on; saveConfig(this.lib.cfg); this.emit('auto'); if (on) void this.lookAround(driveId); }
  unwatch(id: string) {
    const { driveId } = this.mine(id), d = this.lib.cfg.drives[driveId];
    d.watched = d.watched!.filter((w) => w.id !== id); saveConfig(this.lib.cfg);
    fs.rmSync(this.memoryFile(driveId, id), { force: true });
    this.emit('auto');
  }
  look() { const who = this.gallery.source; if (who) void this.lookAround(who.driveId); }

  lookAround(driveId: string): Promise<void> {
    const list = (this.lib.cfg.drives[driveId]?.watched || []).filter((w) => w.on);
    if (!list.length || this.watching.has(driveId) || !this.lib.isOpen(driveId)) return Promise.resolve();
    const stop = new AbortController();
    const ended = (async () => {
      if (this.job) await this.job.ended; // what is being added now would be taken twice
      for (const w of list) {
        if (stop.signal.aborted) return;
        await this.lookAt(driveId, w, stop.signal);
        saveConfig(this.lib.cfg); this.emit('auto');
      }
    })().finally(() => { this.watching.delete(driveId); this.emit('auto'); });
    this.watching.set(driveId, { stop, ended });
    this.emit('auto');
    return ended;
  }

  private async lookAt(driveId: string, w: Watched, signal: AbortSignal) {
    const say = (note: string, ok: boolean, added = 0) => { w.last = { at: added ? Date.now() : w.last?.at || 0, added: added || w.last?.added || 0, note, ok }; };
    try {
      const src = this.source(w.place), m = this.memory(driveId, w.id);
      const found = await scan(src, [w.path], undefined, signal);
      const fresh = found.files.filter((f) => !m.seen.has(keyOf(f)) && (this.tries.get(w.id + keyOf(f)) || 0) < 3);
      if (!fresh.length) { say(found.libraries && !found.files.length ? 'This folder is a photo library.' : '', true); return; }
      const target: Target & { done: () => Promise<void> } = await this.lib.signIn(driveId, w.userId);
      const noted = new Set<Entry>();
      let r: AddResult;
      try { r = await addFiles(src, fresh, target, { remove: w.remove, careful: true, tmp: this.tmp, signal, onProgress: () => undefined, onDone: (f, id) => { noted.add(f); this.note(m, f, id); } }); }
      finally { this.save(driveId, w.id, m); await target.done().catch(() => undefined); }
      if (r.failed.length || r.notRemoved) for (const f of fresh) if (!noted.has(f)) this.tries.set(w.id + keyOf(f), (this.tries.get(w.id + keyOf(f)) || 0) + 1);
      const left = r.failed.length + r.notRemoved;
      say(left ? `${left} could not be ${r.failed.length ? 'added' : 'removed from the folder'}.` : r.unfinished ? `${r.unfinished} still being written, added later.` : '', !left, r.added.length);
      if (r.added.length) this.emit('added', { text: `${r.added.length} new from "${w.name}" added.`, driveId, userId: w.userId, count: r.added.length, album: null, problems: false, quiet: true });
    } catch (e: any) { if (!signal.aborted) { console.error('automatic folder', e.message); say(e instanceof NetError || w.place !== HERE ? e.message : 'The folder can\'t be opened right now.', false); } }
  }
}
