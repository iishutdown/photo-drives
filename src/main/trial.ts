// The trial and the normal app share one library and one Docker setup, so only one of them may run at a time.
import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

export const STABLE_NAME = 'Photo Drives';
const STABLE_EXE = process.platform === 'win32' ? 'Photo Drives.exe' : 'photo-drives';

/** Is a program with this file name running? */
export async function isRunning(exe: string): Promise<boolean> {
  if (process.platform === 'win32') {
    const out = await new Promise<string>((resolve, reject) => execFile('tasklist.exe', ['/FI', `IMAGENAME eq ${exe}`, '/FO', 'CSV', '/NH'],
      { windowsHide: true, timeout: 15_000 }, (e, stdout) => (e ? reject(e) : resolve(stdout))));
    return out.toLowerCase().includes(`"${exe.toLowerCase()}"`);
  }
  return fs.readdirSync('/proc').some((pid) => {
    if (!/^\d+$/.test(pid)) return false;
    try { return path.basename(fs.readlinkSync(`/proc/${pid}/exe`)) === exe; } catch { return false; } // gone, or someone else's
  });
}

/** Throws while the normal app is open. */
export async function refuseIfOtherRuns(exe = STABLE_EXE) {
  if (process.env.PHOTO_DRIVES_HOME) return; // tests use their own data folder
  if (await isRunning(exe)) throw new Error('The normal Photo Drives app is open. Both use the same library, so close it first and wait until its window is gone, then try again.');
}
