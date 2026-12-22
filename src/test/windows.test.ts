// Runs only on Windows: the parts that talk to Windows itself.
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const skip = process.platform !== 'win32';

test('PowerShell lists the drives, and never offers the system disk', { skip }, async () => {
  const { listVolumes, detectDrives } = await import('../main/drives');
  const vols = await listVolumes();
  const sys = vols.find((v) => v.device.toUpperCase() === (process.env.SystemDrive || 'C:').toUpperCase());
  assert.ok(sys && sys.sizeBytes > 0 && sys.fsType, JSON.stringify(vols));
  assert.equal(sys.removable, false);
  assert.ok(!(await detectDrives()).some((d) => d.device === sys.device));
  const t = Date.now(); await listVolumes();
  assert.ok(Date.now() - t < 500, 'the second look must not start PowerShell again');
});

test('PowerShell scripts keep quotes, accents and exit codes', { skip }, async () => {
  const { powershell } = await import('../main/engine');
  const r = await powershell(`Write-Output 'é "x" $y'; exit 4`);
  assert.equal(r.out.trim(), 'é "x" $y'); assert.equal(r.code, 4);
});

test('the app window opens and shows the setup or the home screen', { skip, timeout: 90_000 }, async () => {
  const { _electron } = require('playwright-core');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-'));
  const app = await _electron.launch({ args: ['.', `--user-data-dir=${path.join(home, 'profile')}`], cwd: path.join(__dirname, '..', '..'), env: { ...process.env, PHOTO_DRIVES_HOME: home } });
  const win = await app.firstWindow();
  await win.waitForSelector('#engine-go, #add-drive', { timeout: 30_000 });
  await win.waitForTimeout(3000);
  const state = await win.evaluate("pd.call('engine:state')");
  assert.equal(await win.locator('#engine-go').count(), state === 'ready' ? 0 : 1);
  await app.close();
});
