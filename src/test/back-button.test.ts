// The back button must sit at the same spot on every screen, so clicking there again and again
// goes from a profile's photos all the way out to the drives.
// Runs the real app (window hidden, needs a display) against a fake drive and a throwaway data folder.
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const HOOK = `
const { app, dialog, BrowserWindow } = require('electron');
const fs = require('node:fs'), http = require('node:http');
const root = process.env.TEST_APP_ROOT;
const { Library } = require(root + '/dist/main/library.js');
const { DriveWatcher } = require(root + '/dist/main/drives.js');
const result = { spots: {}, screens: [] };
const finish = (error) => { result.error = error; fs.writeFileSync(process.env.TEST_LOG, JSON.stringify(result)); app.exit(0); };
dialog.showErrorBox = (t, m) => finish(m);
process.on('uncaughtException', (e) => finish(e.stack));
DriveWatcher.prototype.start = function () {};
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end('ok'); }).listen(0, '127.0.0.1');
const known = { id: 'fake', name: 'Fake' };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
Library.prototype.cards = () => [{ fsUuid: 'F', label: 'Fake', added: true, known, isPhotoDrive: true, mounted: true, status: 'open', sizeBytes: 9, freeBytes: 1 }];
Library.prototype.profiles = async () => { await pause(400); return [{ id: 'u', name: 'Me' }]; };
Library.prototype.openProfile = async () => ({ url: 'http://127.0.0.1:' + srv.address().port, token: 't' });
Library.prototype.getSettings = async () => { await pause(400); return { immich: {}, stack: {} }; };
Library.prototype.currentImmichConfig = async () => null;
app.on('browser-window-created', (_e, w) => w.hide());
app.whenReady().then(async () => {
  await pause(300);
  const w = BrowserWindow.getAllWindows()[0];
  if (w.webContents.isLoading()) await new Promise((r) => w.webContents.once('did-finish-load', r));
  const js = (code) => w.webContents.executeJavaScript(code);
  const until = async (code) => { for (let i = 0; i < 100; i++) { if (await js(code)) return; await pause(50); } throw new Error('never happened: ' + code); };
  const shot = async (name) => { if (process.env.TEST_SHOTS) fs.writeFileSync(process.env.TEST_SHOTS + '/' + name + '.png', (await w.webContents.capturePage()).toPNG()); };
  // where the visible back button is
  const spot = async (name) => {
    result.spots[name] = await js("(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.startsWith('←') && x.getClientRects().length); if (!b) return null; const r = b.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; })()");
    await shot(name);
  };
  const press = (sel) => js("document.querySelector(" + JSON.stringify(sel) + ").click()");
  for (const [width, height] of [[1400, 900], [900, 600], [1920, 1080]]) {
    w.setContentSize(width, height); await pause(300);
    const at = (n) => n + ' ' + width;
    await until("state.screen === 'home' && !!document.querySelector('.drive .primary')");
    await press('.drive .primary');
    await until("state.screen === 'loading'"); await spot(at('loading profiles'));
    await until("state.screen === 'profiles'"); await spot(at('profiles'));
    js('void renderSettings()'); await pause(100); await spot(at('loading settings'));
    await until("!!document.querySelector('.savebar')"); await spot(at('settings'));
    await js("document.getElementById('app').scrollTop = 500"); await spot(at('settings scrolled'));
    await js('renderProfiles()');
    await press('.tile'); await until("state.screen === 'viewer'"); await spot(at('photos'));
    // the cursor stays where the photos' back button was
    const [x, y, bw, bh] = result.spots[at('photos')];
    const click = () => js("(() => { const e = document.elementFromPoint(" + (x + bw / 2) + "," + (y + bh / 2) + "); const b = e && e.closest('button'); if (b) b.click(); return state.screen; })()");
    const seen = [await click()];
    await until("state.screen === 'profiles'");
    seen.push(await click());
    seen.push(await click()); // one click too many does nothing
    // leaving while something is still loading must not be undone when the loading ends
    await press('.drive .primary'); await until("state.screen === 'loading'"); seen.push(await click());
    js('void renderSettings()'); await pause(100); seen.push(await click());
    await pause(700); seen.push(await js("document.querySelector('.savebar') ? 'settings' : state.screen"));
    result.screens.push(seen);
    if (seen.at(-1) !== 'home') await js('renderHome()');
  }
  finish();
}).catch((e) => finish(e.stack));
`;

test('the back button stays at one spot from the photos out to the drives', { timeout: 60000, skip: process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY }, async () => {
  const root = path.join(__dirname, '..', '..');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'photo-drives-test-'));
  const hook = path.join(tmp, 'hook.js');
  fs.writeFileSync(hook, HOOK);
  const env: NodeJS.ProcessEnv = { ...process.env, TEST_APP_ROOT: root, TEST_LOG: path.join(tmp, 'log'), PHOTO_DRIVES_HOME: path.join(tmp, 'home') };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(require('electron') as unknown as string,
    ['--no-sandbox', '--password-store=basic', `--user-data-dir=${tmp}/profile`, '-r', hook, root], { env, stdio: 'ignore' });
  await new Promise<void>((resolve) => {
    const t = setTimeout(() => child.kill('SIGKILL'), 45000);
    child.on('exit', () => { clearTimeout(t); resolve(); });
  });
  const log = fs.existsSync(env.TEST_LOG!) ? fs.readFileSync(env.TEST_LOG!, 'utf8') : '{"error":"the app never finished"}';
  fs.rmSync(tmp, { recursive: true, force: true });
  const r = JSON.parse(log);
  assert.equal(r.error, undefined, log);
  const want = r.spots['photos 1400'];
  assert.ok(want, log);
  for (const [name, spot] of Object.entries(r.spots)) assert.deepEqual(spot, want, `${name}: ${JSON.stringify(r.spots, null, 1)}`);
  for (const seen of r.screens) assert.deepEqual(seen, ['loading', 'home', 'home', 'home', 'home', 'home']);
});
