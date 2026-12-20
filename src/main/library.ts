// Ties drives, per-drive Immich stacks, profiles, PINs and global settings together.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { EventEmitter } from 'node:events';
import * as crypto from 'node:crypto';
import { DetectedDrive, DriveWatcher, MARKER, ejectVolume, mountVolume, inspectMount } from './drives';
import { DriveStack } from './stack';
import { ImmichApi, ImmichUser } from './immich';
import { SecretStore } from './secrets';
import {
  AppConfig, KnownDrive, checkPin, deepMerge, easyPassword, hashPin, isEasyPassword, loadConfig, nextFreePort, randomSecret, saveConfig,
} from './store';

export type DriveStatus = 'idle' | 'starting' | 'open' | 'stopping' | 'error';

export interface DriveCard {
  fsUuid: string; label: string; device: string; sizeBytes: number; freeBytes: number | null;
  mounted: boolean; isPhotoDrive: boolean; known: KnownDrive | null;
  status: DriveStatus; message: string;
}

export interface Profile {
  id: string; name: string; email: string; isAdmin: boolean; avatar: string | null; avatarColor: string; hasPin: boolean;
}

export class Library extends EventEmitter {
  cfg: AppConfig = loadConfig();
  private stacks = new Map<string, DriveStack>();          // by drive id
  private gpuActive = new Map<string, boolean>();             // by drive id
  private status = new Map<string, { status: DriveStatus; message: string }>(); // by fsUuid

  constructor(public watcher: DriveWatcher, private secrets: SecretStore) {
    super();
    watcher.on('change', (list: DetectedDrive[]) => this.onDrivesChanged(list));
  }

  // ---------------- drive list ----------------
  knownFor(d: DetectedDrive): KnownDrive | null {
    if (d.layout?.markerId && this.cfg.drives[d.layout.markerId]) return this.cfg.drives[d.layout.markerId];
    return Object.values(this.cfg.drives).find((k) => k.fsUuids.includes(d.fsUuid)) || null;
  }

  cards(): DriveCard[] {
    return this.watcher.current.map((d) => {
      const st = this.status.get(d.fsUuid) || { status: 'idle' as DriveStatus, message: '' };
      return {
        fsUuid: d.fsUuid, label: d.label || d.device, device: d.device, sizeBytes: d.sizeBytes, freeBytes: d.freeBytes,
        mounted: !!d.mountpoint, isPhotoDrive: !!d.layout, known: this.knownFor(d), ...st,
      };
    });
  }

  private setStatus(fsUuid: string, status: DriveStatus, message = '') {
    this.status.set(fsUuid, { status, message });
    this.emit('drives', this.cards());
  }

  private async onDrivesChanged(list: DetectedDrive[]) {
    // a drive whose Immich is running was unplugged or unmounted: stop its stack
    for (const [id, stack] of this.stacks) {
      const still = list.find((d) => d.mountpoint === stack.mountpoint && this.knownFor(d)?.id === id);
      if (!still) {
        this.stacks.delete(id);
        stack.stopWatchdog();
        stack.stop().catch(() => undefined);
        this.emit('drive-lost', id);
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

  // ---------------- open / set up / close ----------------
  async openDrive(fsUuid: string): Promise<KnownDrive> {
    const d = this.detected(fsUuid);
    try {
      this.setStatus(fsUuid, 'starting', 'Mounting the drive…');
      const mp = await mountVolume(d);
      const layout = inspectMount(mp);
      if (!layout) throw new Error('This drive has no photo library yet. Use "Set up this drive".');
      let known = this.knownFor({ ...d, layout, mountpoint: mp });
      if (!known) {
        const id = layout.markerId || crypto.randomUUID().slice(0, 8);
        known = { id, name: d.label || 'Photo drive', fsUuids: [d.fsUuid], port: nextFreePort(this.cfg), dataSubdir: layout.dataSubdir, createdAt: new Date().toISOString() };
        this.cfg.drives[id] = known; saveConfig(this.cfg);
      }
      const stack = new DriveStack(known, mp);
      const { gpu } = await stack.start(this.cfg.stack.gpu, (m) => this.setStatus(fsUuid, 'starting', m));
      this.gpuActive.set(known.id, gpu);
      this.stacks.set(known.id, stack);
      this.setStatus(fsUuid, 'starting', 'Preparing profiles…');
      await this.ensureCredentials(stack);
      await this.pushSettings(stack).catch((e) => console.error('settings push failed', e));
      this.setStatus(fsUuid, 'open', gpu ? 'GPU acceleration on' : 'Running on CPU');
      return known;
    } catch (e: any) {
      this.setStatus(fsUuid, 'error', e.message);
      throw e;
    }
  }

  /** Turns an empty (or non-photo) drive into a photo drive with a fresh library. */
  async setupDrive(fsUuid: string, driveName: string, firstProfileName: string): Promise<KnownDrive> {
    const d = this.detected(fsUuid);
    this.setStatus(fsUuid, 'starting', 'Preparing the drive…');
    try {
      const mp = await mountVolume(d);
      if (inspectMount(mp)) throw new Error('This drive already has a photo library.');
      const id = crypto.randomUUID().slice(0, 8);
      const known: KnownDrive = { id, name: driveName || d.label || 'Photo drive', fsUuids: [d.fsUuid], port: nextFreePort(this.cfg), dataSubdir: 'immich-data', createdAt: new Date().toISOString() };
      fs.mkdirSync(path.join(mp, known.dataSubdir), { recursive: true });
      fs.writeFileSync(path.join(mp, MARKER), JSON.stringify({ id, name: known.name, dataSubdir: known.dataSubdir, createdAt: known.createdAt, app: 'Photo Drives' }, null, 2));
      this.cfg.drives[id] = known; saveConfig(this.cfg);
      const stack = new DriveStack(known, mp);
      const { gpu } = await stack.start(this.cfg.stack.gpu, (m) => this.setStatus(fsUuid, 'starting', m));
      this.gpuActive.set(id, gpu);
      this.stacks.set(id, stack);
      const email = 'admin@photodrives.local', password = randomSecret();
      await stack.api.adminSignUp(firstProfileName || 'Me', email, password);
      this.secrets.set(`${id}/admin`, JSON.stringify({ email, password }));
      await this.ensureCredentials(stack);
      await this.pushSettings(stack);
      this.setStatus(fsUuid, 'open');
      return known;
    } catch (e: any) { this.setStatus(fsUuid, 'error', e.message); throw e; }
  }

  async closeDrive(driveId: string) {
    const s = this.stacks.get(driveId);
    if (!s) return;
    const d = this.watcher.current.find((x) => this.knownFor(x)?.id === driveId);
    if (d) this.setStatus(d.fsUuid, 'stopping', 'Stopping Immich…');
    await s.stop();
    this.stacks.delete(driveId);
    if (d) this.setStatus(d.fsUuid, 'idle');
  }

  async ejectDrive(fsUuid: string) {
    const d = this.detected(fsUuid);
    const k = this.knownFor(d);
    if (k) await this.closeDrive(k.id);
    await ejectVolume(d);
    this.status.delete(fsUuid);
  }

  isOpen(driveId: string) { return this.stacks.has(driveId); }

  async closeAll() { await Promise.all([...this.stacks.keys()].map((id) => this.closeDrive(id).catch(() => undefined))); }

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
      pw = randomSecret();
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
    if (!pw || !isEasyPassword(pw)) {
      pw = easyPassword();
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
        if (gpuChanged) this.gpuActive.set(s.drive.id, (await s.start(stack.gpu)).gpu);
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
