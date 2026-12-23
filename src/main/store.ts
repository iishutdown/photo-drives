// App data on the laptop: config (drives, settings, PINs) and per-drive folders.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import type { NetworkDrive } from './network';
import type { SyncState } from './save';
import type { Uploads } from './importer';
import type { Watched } from './adder';
import type { Place } from './storage';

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
  /** taken off the home screen by the user; "Add drive" brings it back */
  hidden?: boolean;
  /** which save on the drive this computer's database matches, see save.ts */
  sync?: SyncState;
  /** what the drive said about its phone uploads folder the last time it was open, see importer.ts */
  uploads?: Uploads | null;
  /** folders whose new photos are added by themselves, on this computer, see adder.ts */
  watched?: Watched[];
}

export interface PinRecord { salt: string; hash: string }

export interface AppConfig {
  drives: Record<string, KnownDrive>;
  /** partial Immich system-config, deep-merged into each drive's config when it opens */
  immichSettings: Record<string, unknown>;
  /** stack-level options that are not part of Immich's system-config */
  stack: { gpu: boolean; phoneAlwaysOn?: boolean };
  /** version of the built-in performance tuning already merged into immichSettings */
  tuned?: number;
  /** optional app PINs, key `${driveId}/${userId}` */
  pins: Record<string, PinRecord>;
  /** shared drives added by the user, by id ("net:…"); their passwords are in the secret store */
  network: Record<string, NetworkDrive>;
  /** storage on the network and the internet that photos were added from; passwords are in the secret store */
  places: Record<string, Place>;
  /** tells this computer from others that use the same drives */
  computerId: string;
}

const defaults = (): AppConfig => ({
  drives: {},
  immichSettings: {
    backup: { database: { enabled: true, cronExpression: '0 02 * * *', keepLastAmount: 14 } },
    ffmpeg: { accel: 'nvenc', accelDecode: true },
  },
  stack: { gpu: true },
  pins: {},
  network: {},
  places: {},
  computerId: crypto.randomUUID(),
});

const configPath = () => path.join(dataRoot(), 'config.json');

/**
 * Tuned for this laptop (Ryzen 9 7945HX 16c/32t, 30 GB RAM, RTX 4070 8 GB) with photos on a
 * USB 2.5" hard drive: CPU/GPU-heavy jobs run wide, disk-heavy jobs stay moderate so the
 * USB link isn't saturated (it has dropped out under heavy load before).
 * Only affects new items; nothing is re-processed automatically.
 */
export const TUNING_VERSION = 3;
export const TUNED_SETTINGS = {
  job: {
    thumbnailGeneration: { concurrency: 8 }, metadataExtraction: { concurrency: 8 },
    videoConversion: { concurrency: 3 }, smartSearch: { concurrency: 4 }, faceDetection: { concurrency: 4 }, // GPU memory, not speed, is the limit
    library: { concurrency: 4 }, sidecar: { concurrency: 8 }, search: { concurrency: 8 },
    migration: { concurrency: 4 }, backgroundTask: { concurrency: 8 }, ocr: { concurrency: 4 },
  },
  // multilingual smart search (French/Arabic/English...); fits easily in the RTX 4070's 8 GB
  machineLearning: { enabled: true, clip: { enabled: true, modelName: 'nllb-clip-large-siglip__v1' } },
  ffmpeg: {
    accel: 'nvenc', accelDecode: true, targetVideoCodec: 'h264', acceptedVideoCodecs: ['h264', 'hevc'],
    targetResolution: '1080', crf: 23, preset: 'slow', transcode: 'required', maxBitrate: '0', twoPass: false,
  },
  image: {
    thumbnail: { format: 'webp', size: 360, quality: 85 },
    preview: { format: 'jpeg', size: 2160, quality: 90 },
    fullsize: { enabled: true, format: 'jpeg', quality: 90 },
  },
};

export function loadConfig(): AppConfig {
  let cfg: AppConfig, raw: any = null;
  try {
    raw = JSON.parse(fs.readFileSync(configPath(), 'utf8'));
    const d = defaults();
    cfg = { ...d, ...raw, stack: { ...d.stack, ...(raw.stack || {}) } };
  } catch {
    cfg = defaults();
  }
  let changed = !raw?.computerId; // it must stay the same from now on
  if ((cfg.tuned || 0) < TUNING_VERSION) {
    cfg.immichSettings = deepMerge(cfg.immichSettings, TUNED_SETTINGS);
    cfg.tuned = TUNING_VERSION;
    changed = true;
  }
  if (changed) try { saveConfig(cfg); } catch { /* read-only run */ }
  return cfg;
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

/** Easy to type on a phone: four short words and three digits, e.g. "tiger-lamp-ocean-rope-427" (~43 bits). */
export function easyPassword(): string {
  const { WORDS } = require('./words') as { WORDS: string[] };
  const w = Array.from({ length: 4 }, () => WORDS[crypto.randomInt(WORDS.length)]);
  return `${w.join('-')}-${String(crypto.randomInt(1000)).padStart(3, '0')}`;
}
export const isEasyPassword = (p: string) => /^[a-z]+(-[a-z]+){3}-\d{3}$/.test(p);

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
