// Closing the window with a profile open must quit cleanly and stop the drive's Immich.
// Runs the real app (window hidden, needs a display) against a fake drive and a throwaway data folder.
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const HOOK = `
const { app, dialog, BrowserWindow, webContents } = require('electron');
const http = require('node:http');
const root = process.env.TEST_APP_ROOT;
const { Library } = require(root + '/dist/main/library.js');
const { DriveWatcher } = require(root + '/dist/main/drives.js');
const say = (m) => require('node:fs').appendFileSync(process.env.TEST_LOG, 'TEST:' + m + '\\n');
dialog.showErrorBox = (t, m) => say('error ' + m);
process.on('uncaughtException', (e) => say('error ' + e.stack));
DriveWatcher.prototype.start = function () {};
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end('ok'); }).listen(0, '127.0.0.1');
Library.prototype.openProfile = async function () {
  this.cfg.drives.fake = { id: 'fake', name: 'Fake', fsUuids: ['F'], port: 1 };
  this.watcher.current = [{ fsUuid: 'F', label: 'Fake', device: 'x', mountpoint: '/x', sizeBytes: 1, freeBytes: 1, layout: null }];
  this.stacks.set('fake', { drive: { id: 'fake' }, mountpoint: '/x', stopWatchdog() {}, close: async () => say('stopped') });
  return { url: 'http://127.0.0.1:' + srv.address().port, token: 't' };
};
app.on('browser-window-created', (_e, w) => w.hide());
app.whenReady().then(async () => {
  await new Promise((r) => setTimeout(r, 300));
  const w = BrowserWindow.getAllWindows()[0];
  if (w.webContents.isLoading()) await new Promise((r) => w.webContents.once('did-finish-load', r));
  const ask = (name, ...args) => require('electron').ipcMain._invokeHandlers.get(name)({}, ...args);
  const res = await ask('profiles:open', 'fake', 'u'), page = await ask('view:open', '/map', 224); // one of Immich's own pages too
  say('opened ' + (res.ok && page.ok) + ' views=' + webContents.getAllWebContents().length);
  w.close();
});
`;

test('closing the window with a profile open quits and stops the drive', { timeout: 60000, skip: process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY }, async () => {
  const root = path.join(__dirname, '..', '..');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'photo-drives-test-'));
  const hook = path.join(tmp, 'hook.js');
  fs.writeFileSync(hook, HOOK);
  const env: NodeJS.ProcessEnv = { ...process.env, TEST_APP_ROOT: root, TEST_LOG: path.join(tmp, 'log'), PHOTO_DRIVES_HOME: path.join(tmp, 'home') };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(require('electron') as unknown as string,
    ['--no-sandbox', '--password-store=basic', `--user-data-dir=${tmp}/profile`, '-r', hook, root], { env });
  let out = '';
  child.stdout.on('data', (b) => { out += b; });
  child.stderr.on('data', (b) => { out += b; });
  const code = await new Promise<number | null>((resolve) => {
    const t = setTimeout(() => child.kill('SIGKILL'), 20000);
    child.on('exit', (c) => { clearTimeout(t); resolve(c); });
  });
  if (fs.existsSync(env.TEST_LOG!)) out += fs.readFileSync(env.TEST_LOG!, 'utf8');
  out += `exit code ${code}\n`;
  fs.rmSync(tmp, { recursive: true, force: true });
  assert.match(out, /TEST:opened true views=2/, out);
  assert.doesNotMatch(out, /TEST:error/, out);
  assert.match(out, /TEST:stopped/, out);
  assert.equal(code, 0, 'the app should exit on its own\n' + out);
});
