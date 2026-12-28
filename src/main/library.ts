// Ties drives, per-drive Immich stacks, profiles, PINs and global settings together.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { EventEmitter } from 'node:events';
import * as crypto from 'node:crypto';
import { DetectedDrive, DriveWatcher, MARKER, ejectVolume, mountVolume, inspectMount } from './drives';
import { Uploads, checkFolder, describe } from './importer';
import type { Target } from './adding';
import { UploadList, Uploads as UploadItems } from './upload-list';
import { DriveStack, OpenContext, STEP } from './stack';
import { Choice } from './save';
import { NetError, NetMount, NetworkDrive, NetworkWatcher, parseAddress, sameShare } from './network';
import { ImmichApi, ImmichUser } from './immich';
import { SecretStore } from './secrets';
import {
  AppConfig, KnownDrive, checkPin, deepMerge, easyPassword, hashPin, isEasyPassword, loadConfig, nextFreePort, randomSecret, saveConfig, driveDir,
} from './store';

export type DriveStatus = 'idle' | 'starting' | 'open' | 'stopping' | 'error';

export interface DriveCard {
  fsUuid: string; label: string; device: string; sizeBytes: number; freeBytes: number | null;
  mounted: boolean; isPhotoDrive: boolean; known: KnownDrive | null;
  status: DriveStatus; message: string; network: boolean;
  /** step of opening the drive, see STEP */
  step: number;
  /** on the home screen: only drives the user added are */
  added: boolean;
}

export interface Profile {
  id: string; name: string; email: string; isAdmin: boolean; avatar: string | null; avatarColor: string; hasPin: boolean;
}

/** How often the uploads folder is looked at while a drive is open. */
const IMPORT_EVERY_MS = 10 * 60_000;

export class Library extends EventEmitter {
  cfg: AppConfig = loadConfig();
  private stacks = new Map<string, DriveStack>();          // by drive id
  private gpuActive = new Map<string, boolean>();             // by drive id
  private status = new Map<string, { status: DriveStatus; message: string; step: number }>(); // by fsUuid

  private stopping = new Set<Promise<void>>(); // stacks of lost drives, still shutting down
  readonly net = new NetworkWatcher(() => Object.values(this.cfg.network));

  constructor(public watcher: DriveWatcher, private secrets: SecretStore) {
    super();
    watcher.extra = () => this.net.drives();
    watcher.on('change', (list: DetectedDrive[]) => this.onDrivesChanged(list));
  }

  // ---------------- drive list ----------------
  knownFor(d: DetectedDrive): KnownDrive | null {
    if (d.layout?.markerId && this.cfg.drives[d.layout.markerId]) return this.cfg.drives[d.layout.markerId];
    return Object.values(this.cfg.drives).find((k) => k.fsUuids.includes(d.fsUuid)) || null;
  }

  cards(): DriveCard[] {
    return this.watcher.current.map((d) => {
      const st = this.status.get(d.fsUuid) || { status: 'idle' as DriveStatus, message: '', step: 0 };
      const known = this.knownFor(d);
      return {
        fsUuid: d.fsUuid, label: d.label || d.device, device: d.device, sizeBytes: d.sizeBytes, freeBytes: d.freeBytes,
        mounted: !!d.mountpoint, isPhotoDrive: !!d.layout, known, network: !!d.network, added: !!d.network || (!!known && !known.hidden), ...st,
      };
    });
  }

  private setStatus(fsUuid: string, status: DriveStatus, message = '', step = 0) {
    this.status.set(fsUuid, { status, message, step });
    this.emit('drives', this.cards());
  }

  private async onDrivesChanged(list: DetectedDrive[]) {
    // a drive whose Immich is running was unplugged or unmounted: stop its stack
    for (const [id, stack] of this.stacks) {
      const still = list.find((d) => d.mountpoint === stack.mountpoint && this.knownFor(d)?.id === id);
      if (!still) {
        this.stacks.delete(id);
        this.net.release(stack.mountpoint);
        for (const [uuid, s] of this.status) if (s.status === 'open' && !list.some((d) => d.fsUuid === uuid && d.mountpoint)) this.status.delete(uuid);
        stack.stopWatchdog();
        void this.beforeClose(id).catch(() => undefined);
        const p: Promise<void> = stack.stop().catch(() => undefined).finally(() => this.stopping.delete(p));
        this.stopping.add(p);
        this.emit('drive-lost', id, !!this.cfg.network[stack.mountpoint]);
      }
    }
    this.emit('drives', this.cards());
  }

  private detected(fsUuid: string): DetectedDrive {
    const d = this.watcher.current.find((x) => x.fsUuid === fsUuid);
    if (!d) throw new Error('That drive is no longer plugged in.');
    return d;
  }

  private stackFor(driveId: string): DriveStack {
    const s = this.stacks.get(driveId);
    if (!s) throw new Error('This drive is not open.');
    return s;
  }

  // ---------------- network drives ----------------
  private async reachNetwork(saved: NetworkDrive, password: string): Promise<NetMount> {
    const { mount, found } = await NetMount.connect(saved, password);
    this.cfg.network[saved.id] = { ...saved, ...found };
    saveConfig(this.cfg);
    this.net.setOnline(saved.id, true);
    this.refresh();
    return mount;
  }

  /** Tries the shared drive and, if it works, keeps it on the home screen. Writes nothing on it. */
  async addNetworkDrive(address: string, user: string, password: string): Promise<{ id: string; hasLibrary: boolean }> {
    const a = parseAddress(address);
    const addr = { ...a, user: user.trim() || a.user };
    const old = Object.values(this.cfg.network).find((d) => sameShare(d, addr));
    if (old && this.stacks.size && [...this.stacks.values()].some((s) => s.mountpoint === old.id)) throw new Error('This network drive is already open.');
    const id = old?.id || `net:${crypto.randomUUID().slice(0, 8)}`;
    await this.reachNetwork({ id, ...addr, layout: null, sizeBytes: 0, freeBytes: null }, password);
    this.secrets.set(id, password);
    this.status.delete(id);
    this.refresh();
    return { id, hasLibrary: !!this.cfg.network[id].layout };
  }

  /** Takes a network drive off the home screen. Everything on the drive, and its database here, stays. */
  async forgetNetworkDrive(id: string) {
    const open = [...this.stacks.values()].find((s) => s.mountpoint === id);
    if (open) await this.closeDrive(open.drive.id);
    delete this.cfg.network[id]; saveConfig(this.cfg);
    this.secrets.set(id, '');
    this.status.delete(id);
    this.refresh();
  }

  private refresh() {
    this.watcher.current = [...this.watcher.current.filter((d) => !d.network), ...this.net.drives()];
    this.emit('drives', this.cards());
  }

  /** Makes the drive's files available: mounts a plugged-in drive, or connects to a network one. */
  private async attach(d: DetectedDrive) {
    if (!d.network) { const mp = await mountVolume(d); return { mp, layout: inspectMount(mp), net: undefined }; }
    const saved = this.cfg.network[d.fsUuid];
    if (!saved) throw new Error('This network drive was removed.');
    try {
      const net = await this.reachNetwork(saved, this.secrets.get(saved.id) || '');
      return { mp: saved.id, layout: this.cfg.network[saved.id].layout, net };
    } catch (e) {
      if (e instanceof NetError && e.code !== 'AUTH') this.net.setOnline(saved.id, false);
      throw e;
    }
  }

  private opened(d: DetectedDrive, stack: DriveStack) {
    this.stacks.set(stack.drive.id, stack);
    if (d.network) this.net.use(d.fsUuid, () => stack.canReadPhotos());
  }

  /** Asked before a drive is closed, and told when it is gone: whoever is adding photos to it has to stop. */
  beforeClose: (driveId: string) => Promise<void> = async () => undefined;
  /** Looks at the folders in adder.ts. */
  lookAround: (driveId: string) => Promise<void> = async () => undefined;

  /** A sign-in for adding photos to a profile. */
  async signIn(driveId: string, userId: string): Promise<Target & { done: () => Promise<void> }> {
    const stack = this.stackFor(driveId);
    const user = (await (await this.adminApi(stack)).listUsers()).find((x) => x.id === userId && !x.deletedAt);
    if (!user) throw new Error('The profile is gone.');
    const a = await this.userApi(stack, user);
    return { url: stack.api.baseUrl, token: (a as any).token, check: (c) => stack.checkCopies(c), done: async () => { await a.logout(); } };
  }

  // ---------------- phone uploads (see importer.ts) ----------------
  private importing = new Set<string>(); // by drive id
  /** Shown on the drive and its profiles; only while the drive is open. */
  importStatus: Record<string, string> = {};

  private setImportStatus(driveId: string, text: string) {
    if (text && this.isOpen(driveId)) this.importStatus[driveId] = text; else delete this.importStatus[driveId];
    this.emit('imports', this.importStatus);
  }

  private uploadItems = new Map<string, UploadItems>(); // by drive id
  private itemsOf(driveId: string) {
    let u = this.uploadItems.get(driveId);
    if (!u) this.uploadItems.set(driveId, u = new UploadItems(path.join(driveDir(driveId), 'uploads.json')));
    return u;
  }

  /** For the list in the window: what was found in the folder, and how each one is doing. */
  uploadList(driveId: string): UploadList & { folder: string | null; running: boolean; progress: number } {
    return { ...this.itemsOf(driveId).list(), folder: this.cfg.drives[driveId]?.uploads?.folder || null, running: this.importing.has(driveId), progress: this.importProgress.get(driveId) || 0 };
  }

  private importProgress = new Map<string, number>(); // by drive id, from 0 to 1
  private listTimers = new Map<string, NodeJS.Timeout>();
  /** Tells the window, at most a few times per second: thousands of files can go by. */
  private listChanged(driveId: string) {
    if (this.listTimers.has(driveId)) return;
    this.listTimers.set(driveId, setTimeout(() => { this.listTimers.delete(driveId); this.emit('upload-list', driveId, this.uploadList(driveId)); }, 250));
  }

  /** Small pictures for the list. None for a profile with a PIN: the list can be opened without it. */
  async uploadThumbs(driveId: string, ids: string[]): Promise<Record<string, string>> {
    const stack = this.stackFor(driveId), u = stack.drive.uploads, items = this.itemsOf(driveId);
    if (!u || this.cfg.pins[`${driveId}/${u.userId}`]) return {};
    const user = (await (await this.adminApi(stack)).listUsers()).find((x) => x.id === u.userId);
    if (!user) return {};
    const api = await this.userApi(stack, user);
    const out: Record<string, string> = {};
    try {
      for (const id of ids.slice(0, 40).filter((x) => items.has(x))) {
        const t = await api.thumbnail(id);
        if (t) out[id] = `data:${t.mime};base64,${t.data.toString('base64')}`;
      }
    } finally { await api.logout(); }
    return out;
  }

  clearUploadHistory(driveId: string) { this.itemsOf(driveId).clearHistory(); this.listChanged(driveId); }

  checkUploads(driveId: string) { void this.importNow(this.stackFor(driveId)); }

  /** Looks in the uploads folder now, and again while the drive stays open: a phone may still be sending. */
  private async watchUploads(stack: DriveStack) {
    while (this.stacks.get(stack.drive.id) === stack) {
      await this.importNow(stack);
      await this.lookAround(stack.drive.id).catch((e) => console.error('automatic folders', e));
      // also catches what Immich finished since the last round: small pictures, faces, places
      if (this.stacks.get(stack.drive.id) === stack && !this.closing.has(stack.drive.id)) await stack.writePhoneList();
      await new Promise((r) => setTimeout(r, IMPORT_EVERY_MS).unref());
    }
  }

  private async importNow(stack: DriveStack) {
    const id = stack.drive.id, u = stack.drive.uploads;
    if (!u || this.importing.has(id) || this.closing.has(id)) return;
    this.importing.add(id);
    const items = this.itemsOf(id);
    this.listChanged(id);
    const open = () => this.stacks.get(id) === stack && !this.closing.has(id);
    try {
      const user = (await (await this.adminApi(stack)).listUsers()).find((x) => x.id === u.userId && !x.deletedAt);
      if (!user) { this.setImportStatus(id, 'Phone uploads: the chosen profile is gone. Choose another one.'); return; }
      const api = await this.userApi(stack, user);
      try {
        if (!open()) return;
        const r = await stack.importUploads(u.folder, (api as any).token, (l) => {
          items.take(l); this.listChanged(id);
          if (l.type === 'found' && l.files.length) this.setImportStatus(id, `Phone uploads: ${l.files.length} found. Making sure they are complete…`);
          if (l.type === 'progress') this.importProgress.set(id, l.done / l.total);
          if (l.type === 'progress') this.setImportStatus(id, `Moving phone uploads: ${l.done} of ${l.total}`);
        });
        if (r.error) console.error('phone uploads', r.error);
        const text = describe(r, u.folder);
        this.setImportStatus(id, text);
        if (r.moved) { this.emit('imported', text); if (open()) void stack.writePhoneList(); }
      } finally { await api.logout(); }
    } catch (e: any) {
      if (!open()) return; // closing the drive stops the import
      console.error('phone uploads', e);
      this.setImportStatus(id, /ENOENT[^\n]*scandir/.test(e.stderr || '') ? `Phone uploads: the folder "${u.folder}" is not on the drive.` : 'Phone uploads could not be moved. They are safe in their folder and are tried again later.');
    } finally { this.importing.delete(id); this.importProgress.delete(id); items.finish(); this.listChanged(id); }
  }

  async uploadsOptions(driveId: string) {
    const stack = this.stackFor(driveId);
    const [folders, users] = await Promise.all([stack.folders(), this.adminApi(stack).then((a) => a.listUsers())]);
    return { folders, current: stack.drive.uploads || null, profiles: users.filter((u) => !u.deletedAt).map((u) => ({ id: u.id, name: u.name })) };
  }

  async setUploads(driveId: string, uploads: Uploads | null) {
    const stack = this.stackFor(driveId);
    while (this.importing.has(driveId)) { await stack.stopImport(); await new Promise((r) => setTimeout(r, 300)); } // it may be busy with the old folder
    await stack.setUploads(uploads && { folder: checkFolder(uploads.folder, stack.drive.dataSubdir), userId: String(uploads.userId) });
    saveConfig(this.cfg);
    this.setImportStatus(driveId, '');
    this.emit('drives', this.cards());
    void this.importNow(stack);
  }

  private context(choice?: Choice): OpenContext {
    return { me: this.cfg.computerId, choice, remember: (d) => { this.cfg.drives[d.id] = d; saveConfig(this.cfg); }, usePort: (d, port) => this.usePort(d, port) };
  }

  private usePort(drive: KnownDrive, port: number) {
    if (drive.port === port) return;
    const other = Object.values(this.cfg.drives).find((k) => k.id !== drive.id && k.port === port);
    const busy = other && this.cards().some((c) => c.known?.id === other.id && ['starting', 'open', 'stopping'].includes(c.status));
    if (busy) return; // both are open at once: this one keeps its own port for now
    drive.port = port;
    if (other) other.port = nextFreePort(this.cfg);
  }

  /** A phone signed in to this drive: keep that when the drive is used on another computer. */
  phoneSignedIn(driveId: string) { const s = this.stacks.get(driveId); if (s) s.phoneSignedIn = true; }

  /** PINs of a drive's profiles, by user id. They are saved on the drive with the library. */
  private pinsOf(driveId: string) {
    return Object.fromEntries(Object.entries(this.cfg.pins).filter(([k]) => k.startsWith(`${driveId}/`)).map(([k, v]) => [k.slice(driveId.length + 1), v]));
  }
  private usePins(driveId: string, pins: ReturnType<Library['pinsOf']>) {
    for (const k of Object.keys(this.cfg.pins)) if (k.startsWith(`${driveId}/`)) delete this.cfg.pins[k];
    for (const [user, rec] of Object.entries(pins)) this.cfg.pins[`${driveId}/${user}`] = rec;
    saveConfig(this.cfg);
  }

  // ---------------- open / set up / close ----------------
  /** `choice` answers the question of an AskError from an earlier try. */
  async openDrive(fsUuid: string, choice?: Choice): Promise<KnownDrive> {
    const d = this.detected(fsUuid);
    let started: DriveStack | null = null;
    try {
      this.setStatus(fsUuid, 'starting', d.network ? 'Connecting to the network drive…' : 'Mounting the drive…');
      const { mp, layout, net } = await this.attach(d);
      if (!layout) throw new Error('This drive has no photo library yet. Use "Set up this drive".');
      let known = this.knownFor({ ...d, layout, mountpoint: mp });
      if (!known) {
        const id = layout.markerId || crypto.randomUUID().slice(0, 8);
        known = { id, name: d.label || 'Photo drive', fsUuids: [d.fsUuid], port: nextFreePort(this.cfg), dataSubdir: layout.dataSubdir, createdAt: new Date().toISOString() };
        this.cfg.drives[id] = known; saveConfig(this.cfg);
      }
      if (known.hidden) { delete known.hidden; saveConfig(this.cfg); }
      if (this.stacks.has(known.id) && this.stacks.get(known.id)!.mountpoint !== mp) throw new Error('This library is already open from another place. Close it there first.');
      const stack = started = new DriveStack(known, mp, net);
      const { gpu, pins } = await stack.start(this.cfg.stack.gpu, this.context(choice), (m, step) => this.setStatus(fsUuid, 'starting', m, step));
      if (pins) this.usePins(known.id, pins); // before any profile can be shown
      this.gpuActive.set(known.id, gpu);
      if (!(await stack.hasAdmin())) throw Object.assign(new Error('Setting up this drive was not finished.'), { code: 'UNFINISHED' });
      this.opened(d, stack);
      this.setStatus(fsUuid, 'starting', 'Preparing profiles…', STEP.profiles);
      await this.ensureCredentials(stack);
      await this.pushSettings(stack).catch((e) => console.error('settings push failed', e));
      await stack.markOpened();
      this.setStatus(fsUuid, 'open', gpu ? 'GPU acceleration on' : 'Running on CPU');
      void this.watchUploads(stack);
      return known;
    } catch (e: any) { throw await this.failed(fsUuid, started, e); }
  }

  /** Opening failed: stop what was started, so nothing keeps running behind the user's back. */
  private async failed(fsUuid: string, stack: DriveStack | null, e: any) {
    if (stack) {
      this.stacks.delete(stack.drive.id);
      this.net.release(stack.mountpoint);
      await stack.stop().catch(() => undefined);
    }
    if (e.code === 'ASK') this.setStatus(fsUuid, 'idle'); // a question, not a failure
    else this.setStatus(fsUuid, 'error', e.message);
    return e;
  }

  /** Turns an empty (or non-photo) drive into a photo drive with a fresh library. */
  async setupDrive(fsUuid: string, driveName: string, firstProfileName: string): Promise<KnownDrive> {
    const d = this.detected(fsUuid);
    let started: DriveStack | null = null;
    this.setStatus(fsUuid, 'starting', d.network ? 'Connecting to the network drive…' : 'Preparing the drive…');
    try {
      const { mp, layout, net } = await this.attach(d);
      // a setup that was interrupted left its marker: finish it instead of starting another library
      const half = layout?.markerId ? this.cfg.drives[layout.markerId] : undefined;
      if (layout && !half) throw new Error('This drive already has a photo library.');
      const id = half?.id || crypto.randomUUID().slice(0, 8);
      const known: KnownDrive = half ? Object.assign(half, { name: driveName || half.name, hidden: undefined }) : { id, name: driveName || d.label || 'Photo drive', fsUuids: [d.fsUuid], port: nextFreePort(this.cfg), dataSubdir: 'immich-data', createdAt: new Date().toISOString() };
      const marker = JSON.stringify({ id, name: known.name, dataSubdir: known.dataSubdir, createdAt: known.createdAt, app: 'Photo Drives' }, null, 2);
      if (half) { /* already there */ } else if (net) {
        await net.writeMarker(known.dataSubdir, marker);
        this.cfg.network[d.fsUuid].layout = { markerId: id, dataSubdir: known.dataSubdir };
      } else {
        fs.mkdirSync(path.join(mp, known.dataSubdir), { recursive: true });
        fs.writeFileSync(path.join(mp, MARKER), marker);
      }
      this.cfg.drives[id] = known; saveConfig(this.cfg);
      const stack = started = new DriveStack(known, mp, net);
      const { gpu } = await stack.start(this.cfg.stack.gpu, this.context(), (m, step) => this.setStatus(fsUuid, 'starting', m, step));
      this.gpuActive.set(id, gpu);
      this.opened(d, stack);
      if (half && await stack.hasAdmin()) throw new Error('This drive already has a photo library. Use Open instead.');
      this.setStatus(fsUuid, 'starting', 'Creating your profile…', STEP.profiles);
      const email = 'admin@photodrives.local', password = randomSecret();
      await stack.api.adminSignUp(firstProfileName || 'Me', email, password);
      this.secrets.set(`${id}/admin`, JSON.stringify({ email, password }));
      await this.ensureCredentials(stack);
      await this.pushSettings(stack);
      this.setStatus(fsUuid, 'open');
      void this.watchUploads(stack);
      return known;
    } catch (e: any) { throw await this.failed(fsUuid, started, e); }
  }

  private closing = new Map<string, Promise<void>>();
  /** Saves the library on the drive and stops its Immich. Asking twice waits for the first time. */
  closeDrive(driveId: string): Promise<void> {
    const p = this.closing.get(driveId) || this.closeNow(driveId).finally(() => this.closing.delete(driveId));
    this.closing.set(driveId, p);
    return p;
  }

  private async closeNow(driveId: string) {
    const s = this.stacks.get(driveId);
    if (!s) return;
    const d = this.watcher.current.find((x) => x.mountpoint === s.mountpoint && this.knownFor(x)?.id === driveId);
    this.net.release(s.mountpoint);
    const say = (m: string) => { if (d) this.setStatus(d.fsUuid, 'stopping', m); };
    await this.beforeClose(driveId).catch(() => undefined);
    say('Stopping Immich…');
    try { await s.close(this.context(), this.pinsOf(driveId), say); }
    catch (e) {
      console.error('saving the library failed', e);
      const notice = `Your photos are on "${s.drive.name}", but its albums and other changes could not be saved on it. They are still on this computer. Open the drive here again and close it before using it on another computer.`;
      this.emit('notice', notice);
      throw new Error(notice);
    } finally {
      this.stacks.delete(driveId);
      this.setImportStatus(driveId, '');
      if (d) this.setStatus(d.fsUuid, 'idle');
    }
  }

  async ejectDrive(fsUuid: string) {
    const d = this.detected(fsUuid);
    if (d.network) throw new Error('A network drive is ejected from the router, not from here.');
    const k = this.knownFor(d);
    if (k) await this.closeDrive(k.id);
    await ejectVolume(d);
    this.status.delete(fsUuid);
  }

  /** Takes a plugged-in drive off the home screen until it is added again. Nothing on it is touched. */
  async hideDrive(driveId: string) {
    await this.closeDrive(driveId);
    const k = this.cfg.drives[driveId]; if (!k) return;
    k.hidden = true; saveConfig(this.cfg);
    this.emit('drives', this.cards());
  }

  get anyOpen() { return this.stacks.size > 0; }
  isOpen(driveId: string) { return this.stacks.has(driveId); }

  async closeAll() { await Promise.all([...this.stacks.keys()].map((id) => this.closeDrive(id).catch(() => undefined))); await Promise.all(this.stopping); }

  renameDrive(driveId: string, name: string) {
    const k = this.cfg.drives[driveId]; if (!k) return;
    k.name = name.trim() || k.name; saveConfig(this.cfg);
    this.emit('drives', this.cards());
  }

  // ---------------- credentials (no passwords for the user) ----------------
  private admin(driveId: string): { email: string; password: string } | null {
    const v = this.secrets.get(`${driveId}/admin`); return v ? JSON.parse(v) : null;
  }

  private async adminApi(stack: DriveStack): Promise<ImmichApi> {
    let a = this.admin(stack.drive.id);
    if (a) {
      try { return stack.api.withToken((await stack.api.login(a.email, a.password)).accessToken); }
      catch (e: any) { if (e.status !== 401) throw e; }
    }
    // first time on this laptop (or password changed elsewhere): Immich's own admin reset
    a = await stack.resetAdminPassword();
    this.secrets.set(`${stack.drive.id}/admin`, JSON.stringify(a));
    const r = await stack.api.login(a.email, a.password);
    return stack.api.withToken(r.accessToken);
  }

  /** Gives every account a random password only the app knows (stored in the OS keyring). */
  private async ensureCredentials(stack: DriveStack) {
    const admin = await this.adminApi(stack);
    const adminCred = this.admin(stack.drive.id)!;
    const users = await admin.listUsers();
    const updates: Record<string, string> = {};
    for (const u of users) {
      const key = `${stack.drive.id}/${u.id}`;
      if (u.isAdmin && u.email === adminCred.email) {
        if (this.secrets.get(key) !== adminCred.password) updates[key] = adminCred.password;
        if (u.shouldChangePassword) await admin.updateUser(u.id, { shouldChangePassword: false });
        continue;
      }
      if (this.secrets.get(key)) continue;
      const pw = randomSecret();
      await admin.updateUser(u.id, { password: pw, shouldChangePassword: false });
      updates[key] = pw;
    }
    if (Object.keys(updates).length) this.secrets.setMany(updates);
    return { admin, users };
  }

  private async userApi(stack: DriveStack, user: ImmichUser): Promise<ImmichApi> {
    const key = `${stack.drive.id}/${user.id}`;
    let pw = this.secrets.get(key);
    try {
      if (!pw) throw Object.assign(new Error('no password'), { status: 401 });
      return stack.api.withToken((await stack.api.login(user.email, pw)).accessToken);
    } catch (e: any) {
      if (e.status !== 401) throw e;
      const admin = await this.adminApi(stack);
      pw = pw || randomSecret(); // keep the one a phone may be using
      await admin.updateUser(user.id, { password: pw, shouldChangePassword: false });
      this.secrets.set(key, pw);
      return stack.api.withToken((await stack.api.login(user.email, pw)).accessToken);
    }
  }

  // ---------------- profiles ----------------
  async profiles(driveId: string): Promise<Profile[]> {
    const stack = this.stackFor(driveId);
    const { admin, users } = await this.ensureCredentials(stack);
    const out: Profile[] = [];
    for (const u of users.filter((x) => !x.deletedAt)) {
      let avatar: string | null = null;
      if (u.profileImagePath) {
        const img = await admin.profileImage(u.id);
        if (img) avatar = `data:${img.mime};base64,${img.data.toString('base64')}`;
      }
      out.push({ id: u.id, name: u.name, email: u.email, isAdmin: u.isAdmin, avatar, avatarColor: u.avatarColor || 'primary', hasPin: !!this.cfg.pins[`${driveId}/${u.id}`] });
    }
    return out;
  }

  async renameProfile(driveId: string, userId: string, name: string) {
    const admin = await this.adminApi(this.stackFor(driveId));
    await admin.updateUser(userId, { name: name.trim() });
  }

  async setAvatar(driveId: string, userId: string, file: string) {
    const stack = this.stackFor(driveId);
    const admin = await this.adminApi(stack);
    const user = (await admin.listUsers()).find((u) => u.id === userId);
    if (!user) throw new Error('Profile not found.');
    const ext = path.extname(file).toLowerCase();
    const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : ext === '.heic' ? 'image/heic' : 'image/jpeg';
    const api = await this.userApi(stack, user);
    await api.setOwnProfileImage(fs.readFileSync(file), path.basename(file), mime);
    await api.logout();
  }

  async removeAvatar(driveId: string, userId: string) {
    const stack = this.stackFor(driveId);
    const admin = await this.adminApi(stack);
    const user = (await admin.listUsers()).find((u) => u.id === userId);
    if (!user) return;
    const api = await this.userApi(stack, user);
    await api.deleteOwnProfileImage();
    await api.logout();
  }

  async addProfile(driveId: string, name: string) {
    const stack = this.stackFor(driveId);
    const admin = await this.adminApi(stack);
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.|\.$/g, '') || 'user';
    const email = `${slug}.${crypto.randomBytes(3).toString('hex')}@photodrives.local`;
    const pw = randomSecret();
    const u = await admin.createUser(name.trim(), email, pw);
    this.secrets.set(`${driveId}/${u.id}`, pw);
  }

  setPin(driveId: string, userId: string, pin: string | null) {
    const key = `${driveId}/${userId}`;
    if (pin === null || pin === '') delete this.cfg.pins[key];
    else {
      if (!/^\d{4,8}$/.test(pin)) throw new Error('A PIN is 4 to 8 digits.');
      this.cfg.pins[key] = hashPin(pin);
    }
    saveConfig(this.cfg);
  }

  /** Logs the profile in and returns what the window needs to show Immich as that user. */
  async openProfile(driveId: string, userId: string, pin?: string): Promise<{ url: string; token: string }> {
    const rec = this.cfg.pins[`${driveId}/${userId}`];
    if (rec && !(pin && checkPin(pin, rec))) throw Object.assign(new Error('Wrong PIN.'), { code: 'PIN' });
    const stack = this.stackFor(driveId);
    const admin = await this.adminApi(stack);
    const user = (await admin.listUsers()).find((u) => u.id === userId);
    if (!user) throw new Error('Profile not found.');
    const api = await this.userApi(stack, user);
    return { url: stack.api.baseUrl, token: (api as any).token };
  }

  /** Login for the official Immich phone app: gives the profile an easy-to-type password (once). */
  async phoneAppLogin(driveId: string, userId: string): Promise<{ email: string; password: string }> {
    const stack = this.stackFor(driveId);
    const admin = await this.adminApi(stack);
    const user = (await admin.listUsers()).find((u) => u.id === userId);
    if (!user) throw new Error('Profile not found.');
    const key = `${driveId}/${userId}`;
    let pw = this.secrets.get(key);
    // another computer that opened this drive may have changed it since
    const works = async (p: string) => stack.api.login(user.email, p).then(async (r) => { await stack.api.withToken(r.accessToken).logout(); return true; }, () => false);
    if (!pw || !isEasyPassword(pw) || !(await works(pw))) {
      if (!pw || !isEasyPassword(pw)) pw = easyPassword();
      await admin.updateUser(userId, { password: pw, shouldChangePassword: false });
      this.secrets.set(key, pw);
      const a = this.admin(driveId);
      if (a && a.email === user.email) this.secrets.set(`${driveId}/admin`, JSON.stringify({ email: a.email, password: pw }));
    }
    return { email: user.email, password: pw };
  }

  // ---------------- global settings ----------------
  getSettings() { return { immich: this.cfg.immichSettings, stack: this.cfg.stack }; }

  async setSettings(immich: Record<string, unknown>, stack: { gpu: boolean; phoneAlwaysOn?: boolean }) {
    const gpuChanged = stack.gpu !== this.cfg.stack.gpu;
    this.cfg.immichSettings = immich; this.cfg.stack = stack; saveConfig(this.cfg);
    const results: string[] = [];
    for (const s of this.stacks.values()) {
      try {
        if (gpuChanged) this.gpuActive.set(s.drive.id, (await s.restart(stack.gpu)).gpu);
        await this.pushSettings(s); results.push(`${s.drive.name}: applied`);
      } catch (e: any) { results.push(`${s.drive.name}: ${e.message}`); }
    }
    return results;
  }

  private async pushSettings(stack: DriveStack) {
    const admin = await this.adminApi(stack);
    const current = await admin.getSystemConfig();
    let merged = deepMerge(current, this.cfg.immichSettings);
    // NVENC only works when the stack really has the GPU; fall back to software otherwise
    if (!this.gpuActive.get(stack.drive.id) && merged.ffmpeg?.accel === 'nvenc') {
      merged = deepMerge(merged, { ffmpeg: { accel: 'disabled', accelDecode: false } });
    }
    if (JSON.stringify(merged) !== JSON.stringify(current)) await admin.setSystemConfig(merged);
  }

  /** The drive's current Immich config, for showing defaults in the settings page. */
  async currentImmichConfig(): Promise<Record<string, any> | null> {
    const s = this.stacks.values().next().value as DriveStack | undefined;
    if (!s) return null;
    return (await this.adminApi(s)).getSystemConfig();
  }
}
