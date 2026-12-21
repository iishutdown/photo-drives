// Detects plugged-in drives and recognizes photo drives.
// Linux: lsblk (+ udisksctl to mount/eject). Windows: PowerShell Get-Volume, and Explorer's own Eject.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { powershell, unmountLetter } from './engine';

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
  /** a shared drive on the home network; its mountpoint is not a folder of this computer */
  network?: boolean;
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
// The bus tells an external hard drive (which Windows calls "Fixed") from a second internal one.
const PS_VOLUMES = `@(Get-Volume | Where-Object DriveLetter | ForEach-Object {
  $v = $_; $bus = ''
  try { $bus = [string](Get-Partition -DriveLetter $v.DriveLetter -ErrorAction Stop | Get-Disk -ErrorAction Stop).BusType } catch {}
  [pscustomobject]@{ DriveLetter = [string]$v.DriveLetter; FileSystemLabel = $v.FileSystemLabel; FileSystem = $v.FileSystem; Size = $v.Size; UniqueId = $v.UniqueId; DriveType = [string]$v.DriveType; Bus = $bus }
}) | ConvertTo-Json -Compress`;

export function parseWindowsVolumes(json: string, systemDrive = 'C:'): Volume[] {
  const arr: any[] = [].concat(JSON.parse(json.trim() || '[]')); // one drive comes without the [ ]
  return arr.filter((v) => /^[A-Z]$/i.test(v.DriveLetter) && v.FileSystem && Number(v.Size) > 0).map((v) => ({
    device: `${v.DriveLetter}:`, fsUuid: String(v.UniqueId), label: v.FileSystemLabel || '',
    fsType: v.FileSystem, sizeBytes: Number(v.Size), mountpoint: `${v.DriveLetter}:\\`,
    removable: `${v.DriveLetter}:`.toUpperCase() !== systemDrive.toUpperCase() &&
      (v.DriveType === 'Removable' || /^(USB|SD|MMC|1394)$/i.test(v.Bus || '')),
  }));
}

let winCache: { key: string; at: number; vols: Volume[] } | null = null;
/** Starting PowerShell is slow, so it only runs when a drive came or went (and now and then, to be sure). */
async function listWindows(): Promise<Volume[]> {
  const key = (await Promise.all([...'DEFGHIJKLMNOPQRSTUVWXYZAB'].map((l) =>
    fs.promises.stat(`${l}:\\`).then((s) => `${l}${s.dev}`, () => '')))).join(' ');
  if (winCache && winCache.key === key && Date.now() - winCache.at < 60_000) return winCache.vols;
  const r = await powershell(PS_VOLUMES);
  if (r.code !== 0) throw new Error('Windows could not list the drives: ' + r.err.trim().slice(-300));
  winCache = { key, at: Date.now(), vols: parseWindowsVolumes(r.out, process.env.SystemDrive) };
  return winCache.vols;
}

/** The same Eject as in Explorer. Windows says nothing when it refuses, so look whether the drive is gone. */
async function ejectWindows(device: string) {
  if (!/^[A-Z]:$/i.test(device)) throw new Error('That drive can\'t be ejected.');
  const r = await powershell(`
    $i = (New-Object -ComObject Shell.Application).Namespace(17).ParseName('${device}')
    if (!$i) { exit 0 }
    $i.InvokeVerb('Eject')
    for ($n = 0; $n -lt 24; $n++) { Start-Sleep -Milliseconds 500; if (!(Test-Path '${device}\\')) { exit 0 } }
    exit 4`, 40_000);
  winCache = null;
  if (r.code !== 0) throw new Error('Immich is stopped, but Windows did not release the drive. Close any window showing its files, then use "Safely Remove Hardware" next to the clock.');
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

const UD = 'org.freedesktop.UDisks2';
/** Calls a UDisks2 method over D-Bus, letting the desktop show its password prompt if one is needed
 *  (udisksctl can't: run from an app it has no terminal for its own prompt). */
function udisks(objectPath: string, iface: string, method: string) {
  return run('gdbus', ['call', '--system', '--timeout', '120', '--dest', UD, '--object-path', objectPath,
    '--method', `${UD}.${iface}.${method}`, "{'auth.no_user_interaction': <false>}"]);
}

/** True when the drive is mounted by a permanent /etc/fstab entry (only root can unmount those). */
export function inFstab(mountpoint: string): boolean {
  try { return fs.readFileSync('/etc/fstab', 'utf8').split('\n').some((l) => !l.trim().startsWith('#') && l.split(/\s+/)[1] === mountpoint); }
  catch { return false; }
}

/** Unmounts and powers off (safe to unplug). Fails if something still uses the drive. */
export async function ejectVolume(v: Volume): Promise<void> {
  if (process.platform === 'win32') {
    await unmountLetter(v.device).catch(() => undefined); // nothing to let go of when Immich never ran
    return ejectWindows(v.device);
  }
  const block = `/org/freedesktop/UDisks2/block_devices/${path.basename(v.device)}`;
  if (v.mountpoint) {
    try { await udisks(block, 'Filesystem', 'Unmount'); }
    catch (e: any) {
      const msg = String(e.stderr || e.message);
      if (/NotAuthorized|not authorized/i.test(msg)) {
        throw new Error(inFstab(v.mountpoint)
          ? `This drive is set to always mount at ${v.mountpoint} (a system setting), so ejecting it needs your password. ` +
            'Enter it when asked, or use "Power Off" in the Files app. To make Eject work without a password, ' +
            'run the "let the app manage this drive" script once.'
          : 'Ejecting was cancelled or not allowed.');
      }
      if (/busy|target is busy/i.test(msg)) throw new Error('Something is still using the drive (maybe a Files window or a terminal open on it). Close it and try again.');
      throw new Error('Could not unmount the drive: ' + msg.replace(/^.*GDBus\.Error:[\w.]+:\s*/s, '').trim());
    }
  }
  // power off the whole disk so it is safe to unplug
  const info = await run('gdbus', ['call', '--system', '--dest', UD, '--object-path', block, '--method',
    'org.freedesktop.DBus.Properties.Get', `${UD}.Block`, 'Drive']).then((r) => r.stdout).catch(() => '');
  const drive = /objectpath '([^']+)'/.exec(info)?.[1];
  if (drive && drive !== '/') await udisks(drive, 'Drive', 'PowerOff').catch(() => undefined);
}

/** Emits 'change' with the new list whenever drives are plugged, unplugged, mounted or unmounted. */
export class DriveWatcher extends EventEmitter {
  private last = '';
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  current: DetectedDrive[] = [];
  /** more drives to show next to the plugged-in ones (network drives) */
  extra: () => DetectedDrive[] = () => [];

  start(intervalMs = 2000) {
    const tick = async () => {
      try {
        const list = [...await detectDrives(), ...this.extra()];
        const key = JSON.stringify(list.map((d) => [d.device, d.fsUuid, d.mountpoint, !!d.layout, d.layout?.markerId]));
        this.current = list;
        if (key !== this.last) { this.last = key; this.emit('change', list); }
      } catch (e) { console.error('drive list failed', e); }
      if (!this.stopped) this.timer = setTimeout(tick, intervalMs); // only after the last look is done: it can be slow
    };
    tick();
  }

  stop() { this.stopped = true; if (this.timer) clearTimeout(this.timer); }
}
