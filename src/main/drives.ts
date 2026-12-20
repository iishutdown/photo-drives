// Detects plugged-in drives and recognizes photo drives.
// Linux: lsblk (+ udisksctl to mount/eject). Windows: PowerShell Get-Volume.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as path from 'node:path';

const run = promisify(execFile);

export const MARKER = '.photo-drives.json';

export interface Volume {
  device: string;          // /dev/sda1 or "E:"
  fsUuid: string;
  label: string;
  fsType: string;
  sizeBytes: number;
  mountpoint: string | null;
  removable: boolean;      // external/USB, never the system disk
}

export interface DetectedDrive extends Volume {
  /** how the drive's Immich data was found, or null if it isn't a photo drive (yet) */
  layout: { markerId: string | null; dataSubdir: string } | null;
  freeBytes: number | null;
}

/** Looks for the app marker or an existing Immich library on a mounted volume. */
export function inspectMount(mountpoint: string): DetectedDrive['layout'] {
  let markerId: string | null = null;
  let dataSubdir: string | null = null;
  try {
    const m = JSON.parse(fs.readFileSync(path.join(mountpoint, MARKER), 'utf8'));
    markerId = typeof m.id === 'string' ? m.id : null;
    if (typeof m.dataSubdir === 'string') dataSubdir = m.dataSubdir;
  } catch { /* no marker */ }
  if (!dataSubdir) {
    for (const sub of ['immich-data', 'immich', '.']) {
      if (fs.existsSync(path.join(mountpoint, sub, 'library', '.immich')) ||
          fs.existsSync(path.join(mountpoint, sub, 'upload', '.immich'))) { dataSubdir = sub; break; }
    }
  }
  if (!markerId && !dataSubdir) return null;
  return { markerId, dataSubdir: dataSubdir || 'immich-data' };
}

function freeSpace(p: string): number | null {
  try { const s = fs.statfsSync(p); return s.bavail * s.bsize; } catch { return null; }
}

// ---------------- Linux ----------------
interface LsblkDev {
  name: string; path: string; uuid: string | null; label: string | null; fstype: string | null;
  size: number; mountpoints?: (string | null)[]; mountpoint?: string | null;
  rm: boolean; hotplug: boolean; tran: string | null; type: string; children?: LsblkDev[];
}

export function parseLsblk(json: string): Volume[] {
  const tree: { blockdevices: LsblkDev[] } = JSON.parse(json);
  const out: Volume[] = [];
  for (const disk of tree.blockdevices) {
    const parts = disk.children?.length ? disk.children : [disk];
    const all = (d: LsblkDev) => (d.mountpoints ?? [d.mountpoint ?? null]).filter((x): x is string => !!x);
    const isSystem = parts.some((p) => all(p).some((m) => m === '/' || m === '/boot' || m.startsWith('/boot/')));
    const external = !isSystem && (disk.tran === 'usb' || disk.hotplug || disk.rm);
    for (const p of parts) {
      if (!p.fstype || !p.uuid || ['swap', 'LVM2_member', 'crypto_LUKS', 'zfs_member'].includes(p.fstype)) continue;
      const mps = all(p);
      out.push({
        device: p.path, fsUuid: p.uuid, label: p.label || '', fsType: p.fstype,
        sizeBytes: Number(p.size) || 0, mountpoint: mps[0] ?? null, removable: external,
      });
    }
  }
  return out;
}

async function listLinux(): Promise<Volume[]> {
  const { stdout } = await run('lsblk', ['-J', '-b', '-o', 'NAME,PATH,UUID,LABEL,FSTYPE,SIZE,MOUNTPOINTS,RM,HOTPLUG,TRAN,TYPE']);
  return parseLsblk(stdout);
}

// ---------------- Windows ----------------
async function listWindows(): Promise<Volume[]> {
  const ps = 'Get-Volume | Where-Object DriveLetter | Select-Object DriveLetter,FileSystemLabel,FileSystem,Size,UniqueId,DriveType | ConvertTo-Json';
  const { stdout } = await run('powershell.exe', ['-NoProfile', '-Command', ps]);
  const arr = [].concat(JSON.parse(stdout || '[]'));
  const sys = (process.env.SystemDrive || 'C:').toUpperCase();
  return arr.map((v: any) => ({
    device: `${v.DriveLetter}:`, fsUuid: String(v.UniqueId), label: v.FileSystemLabel || '',
    fsType: v.FileSystem || '', sizeBytes: Number(v.Size) || 0, mountpoint: `${v.DriveLetter}:\\`,
    removable: `${v.DriveLetter}:`.toUpperCase() !== sys,
  }));
}

export async function listVolumes(): Promise<Volume[]> {
  return process.platform === 'win32' ? listWindows() : listLinux();
}

export async function detectDrives(): Promise<DetectedDrive[]> {
  const vols = (await listVolumes()).filter((v) => v.removable);
  return vols.map((v) => ({
    ...v,
    layout: v.mountpoint ? inspectMount(v.mountpoint) : null,
    freeBytes: v.mountpoint ? freeSpace(v.mountpoint) : null,
  }));
}

export async function mountVolume(v: Volume): Promise<string> {
  if (v.mountpoint) return v.mountpoint;
  if (process.platform === 'win32') throw new Error('Assign a drive letter in Windows Disk Management.');
  try {
    await run('udisksctl', ['mount', '-b', v.device, '--no-user-interaction']);
  } catch (e: any) {
    const msg = String(e.stderr || e.message);
    if (/ntfs/i.test(v.fsType) && /wrong fs type|bad superblock/i.test(msg)) {
      throw new Error('This drive was unplugged without being ejected, so Linux won\'t open it until it is checked. ' +
        'Start Windows, open a Command Prompt as administrator and run:  chkdsk X: /f  (X = the drive\'s letter). ' +
        'Then plug it back in here.');
    }
    throw new Error('The drive could not be mounted: ' + msg.trim());
  }
  const again = (await listVolumes()).find((x) => x.device === v.device);
  if (!again?.mountpoint) throw new Error('The drive could not be mounted.');
  return again.mountpoint;
}

/** Unmounts and powers off (safe to unplug). Fails if something still uses the drive. */
export async function ejectVolume(v: Volume): Promise<void> {
  if (process.platform === 'win32') return; // Windows: user uses "Safely remove"
  if (v.mountpoint) {
    // fstab mounts (like /mnt/photos) cannot be unmounted without root: leave them, just report
    try { await run('udisksctl', ['unmount', '-b', v.device, '--no-user-interaction']); }
    catch (e: any) { throw new Error('Could not unmount the drive: ' + (e.stderr || e.message)); }
  }
  const disk = v.device.replace(/p?\d+$/, '');
  await run('udisksctl', ['power-off', '-b', disk, '--no-user-interaction']).catch(() => undefined);
}

/** Emits 'change' with the new list whenever drives are plugged, unplugged, mounted or unmounted. */
export class DriveWatcher extends EventEmitter {
  private last = '';
  private timer: NodeJS.Timeout | null = null;
  current: DetectedDrive[] = [];

  start(intervalMs = 2000) {
    const tick = async () => {
      try {
        const list = await detectDrives();
        const key = JSON.stringify(list.map((d) => [d.device, d.fsUuid, d.mountpoint, !!d.layout, d.layout?.markerId]));
        this.current = list;
        if (key !== this.last) { this.last = key; this.emit('change', list); }
      } catch (e) { this.emit('error', e); }
    };
    tick();
    this.timer = setInterval(tick, intervalMs);
  }

  stop() { if (this.timer) clearInterval(this.timer); }
}
