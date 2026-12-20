// App data on the laptop: config (drives, settings, PINs) and per-drive folders.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';

export function dataRoot(): string {
  if (process.env.PHOTO_DRIVES_HOME) return process.env.PHOTO_DRIVES_HOME;
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA || os.homedir(), 'PhotoDrives');
  return path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'photo-drives');
}

export const driveDir = (id: string) => path.join(dataRoot(), 'drives', id);

export interface KnownDrive {
  id: string;
  name: string;
  /** filesystem UUIDs that identify this drive when it has no marker file */
  fsUuids: string[];
  port: number;
  /** subfolder on the drive that holds the Immich data (mounted at /data) */
  dataSubdir: string;
  createdAt: string;
}

export interface PinRecord { salt: string; hash: string }

export interface AppConfig {
  drives: Record<string, KnownDrive>;
  /** partial Immich system-config, deep-merged into each drive's config when it opens */
  immichSettings: Record<string, unknown>;
  /** stack-level options that are not part of Immich's system-config */
  stack: { gpu: boolean };
  /** optional app PINs, key `${driveId}/${userId}` */
  pins: Record<string, PinRecord>;
}

const defaults = (): AppConfig => ({
  drives: {},
  immichSettings: {
    backup: { database: { enabled: true, cronExpression: '0 02 * * *', keepLastAmount: 14 } },
    ffmpeg: { accel: 'nvenc', accelDecode: true },
  },
  stack: { gpu: true },
  pins: {},
});

const configPath = () => path.join(dataRoot(), 'config.json');

export function loadConfig(): AppConfig {
  try {
    const raw = JSON.parse(fs.readFileSync(configPath(), 'utf8'));
    const d = defaults();
    return { ...d, ...raw, stack: { ...d.stack, ...(raw.stack || {}) } };
  } catch {
    return defaults();
  }
}

export function saveConfig(cfg: AppConfig): void {
  fs.mkdirSync(dataRoot(), { recursive: true });
  const tmp = configPath() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, configPath());
}

export function nextFreePort(cfg: AppConfig): number {
  const used = new Set(Object.values(cfg.drives).map((d) => d.port));
  let p = 2284;
  while (used.has(p)) p++;
  return p;
}

// ---------- PINs (scrypt, never stored in clear) ----------
export function hashPin(pin: string): PinRecord {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pin, salt, 32).toString('hex');
  return { salt, hash };
}

export function checkPin(pin: string, rec: PinRecord): boolean {
  const h = crypto.scryptSync(pin, rec.salt, 32);
  const want = Buffer.from(rec.hash, 'hex');
  return h.length === want.length && crypto.timingSafeEqual(h, want);
}

export const randomSecret = (bytes = 24) => crypto.randomBytes(bytes).toString('base64url');

// ---------- deep merge used for settings ----------
export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function deepMerge<T>(base: T, over: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(over)) return (over === undefined ? base : over) as T;
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(over)) {
    out[k] = isPlainObject(v) && isPlainObject(out[k]) ? deepMerge(out[k], v) : v;
  }
  return out as T;
}
