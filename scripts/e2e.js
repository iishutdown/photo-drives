// Drives the real app: home -> open PHOTOS -> profiles -> open a profile -> back. Saves screenshots.
const { _electron } = require('playwright-core');
const fs = require('node:fs'), path = require('node:path');
const out = process.argv[2] || 'e2e-shots';
fs.mkdirSync(out, { recursive: true });
(async () => {
  const app = await _electron.launch({ args: ['.'], cwd: path.join(__dirname, '..'), timeout: 60000 });
  const win = await app.firstWindow();
  const shot = async (name) => {
    const b64 = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
    fs.writeFileSync(path.resolve(out, name + '.png'), Buffer.from(b64, 'base64'));
  };
  await win.waitForSelector('.drive, .empty', { timeout: 20000 });
  await shot('1-home');
  await win.click('.drive .primary');
  await win.waitForSelector('.tile, .status.error', { timeout: 600000 });
  const err = await win.$('.status.error'); if (err) throw new Error('drive error: ' + await err.textContent());
  await win.waitForTimeout(500);
  await shot('2-profiles');
  console.log('profiles:', await win.$$eval('.tname', (e) => e.map((x) => x.textContent)));
  await win.click('.tile');
  await win.waitForSelector('.ph img.in, .gmain .empty', { timeout: 60000 });
  await shot('3-photos');
  await win.click('.srow:has-text("Utilities")');
  await win.waitForTimeout(6000);
  const url = await app.evaluate(({ webContents }) => webContents.getAllWebContents().map((w) => w.getURL()));
  console.log('webContents:', url);
  const v64 = await app.evaluate(async ({ webContents }) => {
    const v = webContents.getAllWebContents().find((w) => w.getURL().includes('127.0.0.1'));
    return v ? (await v.capturePage()).toPNG().toString('base64') : '';
  });
  if (v64) fs.writeFileSync(path.resolve(out, '3-immich-inside.png'), Buffer.from(v64, 'base64'));
  await win.click('.gallery .back');
  await win.waitForSelector('.tile', { timeout: 60000 });
  await win.click('[aria-label=Settings]');
  await win.waitForSelector('.settings section', { timeout: 30000 });
  await shot('4-settings');
  await app.close();
})().catch(async (e) => { console.error('E2E FAILED:', e.message); process.exit(1); });
