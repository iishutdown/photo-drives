import { app, BrowserWindow, WebContentsView, dialog, ipcMain, nativeTheme, safeStorage, session, shell } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { DriveWatcher } from './drives';
import { discover, listShares, parseAddress } from './network';
import { Library } from './library';
import { engineState, restartWindows, setupEngine, stopEngine } from './engine';
import { SecretStore } from './secrets';
import { PhoneShare } from './phone';
import { Gallery, Wanted } from './gallery';
import { Adder } from './adder';
import { computerPlaces } from './sources';
import { Storage } from './storage';
import * as QRCode from 'qrcode';

// Two copies would work on the same library: a second start only shows the first one's window.
const firstCopy = app.requestSingleInstanceLock();
if (!firstCopy) app.exit(0);
app.on('second-instance', () => { if (win?.isMinimized()) win.restore(); win?.focus(); });

// Use the desktop keyring (GNOME Keyring / KWallet) for the app's passwords even when
// Electron can't tell the desktop from the environment (e.g. started from a launcher).
if (process.platform === 'linux' && !app.commandLine.hasSwitch('password-store')) {
  const kde = /kde/i.test(process.env.XDG_CURRENT_DESKTOP || '');
  app.commandLine.appendSwitch('password-store', kde ? 'kwallet6' : 'gnome-libsecret');
}

const TOPBAR = 52;
let win: BrowserWindow | null = null;
let view: WebContentsView | null = null;
let lib: Library;
let phone: PhoneShare;
let storage: Storage;
const gallery = new Gallery();
/** Where Immich's own page sits: under the toolbar, beside the gallery's sidebar. */
let inset = 0;
let whole = false; // Immich with its own menus

// ---------------- light and dark ----------------
let immichTheme = ''; // Immich's own setting while a profile is open
const isDark = () => (immichTheme ? immichTheme === 'dark' : nativeTheme.shouldUseDarkColors);
const windowButtons = () => ({ color: '#00000000', symbolColor: isDark() ? '#ffffff' : '#1c1c1e', height: TOPBAR });
function applyTheme(theme = immichTheme) {
  immichTheme = theme;
  if (!win) return;
  win.setBackgroundColor(isDark() ? '#161618' : '#f2f2f7');
  if (process.platform === 'win32') win.setTitleBarOverlay(windowButtons());
  win.webContents.send('viewer-theme', theme);
}

const immichCss = fs.readFileSync(path.join(__dirname, '../../src/renderer/immich.css'), 'utf8');
const insideCss = fs.readFileSync(path.join(__dirname, '../../src/renderer/immich-inside.css'), 'utf8');
/** Gives Immich the same look, and keeps the bar above it as light or dark as Immich itself. Nothing in Immich is changed or saved. */
async function dressImmich(v: WebContentsView) {
  const page = v.webContents;
  await page.insertCSS(immichCss);
  if (!whole) {
    await page.insertCSS(insideCss);
    // one app, one look: inside the gallery Immich's pages follow the computer too, as the app itself does
    if (await page.executeJavaScript(`(() => { const k = 'immich-ui-theme', t = localStorage.getItem(k); if (!t || t.includes('system')) return false; localStorage.removeItem(k); return true; })()`)) return page.reload();
  }
  const url = page.getURL();
  for (let seen = ''; view === v && !page.isDestroyed() && page.getURL().split('/')[2] === url.split('/')[2];) {
    seen = await page.executeJavaScript(`new Promise((done) => {
      const now = () => (document.documentElement.classList.contains('dark') ? 'dark' : 'light');
      if (now() !== ${JSON.stringify(seen)}) return done(now());
      new MutationObserver((_, o) => { if (now() !== ${JSON.stringify(seen)}) { o.disconnect(); done(now()); } }).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    })`);
    if (view === v) applyTheme(seen);
  }
}

function layoutView() {
  if (!win || !view) return;
  const [w, h] = win.getContentSize();
  view.setBounds({ x: inset, y: TOPBAR, width: Math.max(1, w - inset), height: h - TOPBAR });
}

function closeView() {
  const v = view;
  view = null;
  if (!v) return;
  applyTheme('');
  win?.contentView.removeChildView(v);
  if (v.webContents && !v.webContents.isDestroyed()) v.webContents.close();
}

/** Shows one of Immich's own pages: `left` is the room kept free for the sidebar, -1 for all of Immich with its own menus. */
async function showImmich(where: string, left: number) {
  closeView();
  if (!gallery.source) throw new Error('No profile is open.');
  const { driveId, userId, url, token } = gallery.source;
  if (!where.startsWith('/') || new URL(url + where).origin !== new URL(url).origin) throw new Error('Not a page of this library.');
  whole = left < 0; inset = Math.max(0, left);
  const partition = `persist:photodrive-${driveId}-${userId}`;
  const ses = session.fromPartition(partition);
  for (const [name, value, httpOnly] of [['immich_access_token', token, true], ['immich_auth_type', 'password', true], ['immich_is_authenticated', 'true', false]] as const) {
    await ses.cookies.set({ url, name, value, httpOnly, sameSite: 'lax', expirationDate: Date.now() / 1000 + 400 * 86400 });
  }
  view = new WebContentsView({ webPreferences: { partition, contextIsolation: true, sandbox: true } });
  const shown = view;
  shown.webContents.on('dom-ready', () => { dressImmich(shown).catch(() => undefined); }); // a page that goes away ends it
  shown.setVisible(false); // the app shows that it is loading until Immich has something to show
  view.webContents.setWindowOpenHandler(({ url: target }) => {
    if (target.startsWith(url)) view?.webContents.loadURL(target); else shell.openExternal(target);
    return { action: 'deny' };
  });
  // signing out inside Immich would show its password page: go back to the profiles instead
  // the arrow back of a photo opened from the gallery leads to Immich's own timeline: return to the gallery instead
  if (!whole) view.webContents.on('did-navigate-in-page', (_e, u) => { if (view === shown && new URL(u).pathname === '/photos') win?.webContents.send('view:left'); });
  view.webContents.on('did-navigate-in-page', (_e, u) => { if (/\/auth\/login/.test(u)) win?.webContents.send('view:closed'); });
  view.webContents.on('did-navigate', (_e, u) => { if (/\/auth\/login/.test(u)) win?.webContents.send('view:closed'); });
  win!.contentView.addChildView(view);
  layoutView();
  try { await shown.webContents.loadURL(url + where); }
  catch (e: any) { if (view === shown) throw e; } // left again before it was there
  finally { if (view === shown) shown.setVisible(true); }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1400, height: 900, minWidth: 900, minHeight: 600, backgroundColor: isDark() ? '#161618' : '#f2f2f7',
    // Windows draws its own window buttons on the app's toolbar; elsewhere the desktop's normal title bar stays
    ...(process.platform === 'win32' ? { titleBarStyle: 'hidden' as const, titleBarOverlay: windowButtons() } : {}),
    title: 'Photo Drives', icon: path.join(__dirname, '../../assets/icon.png'), autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false },
  });
  win.on('resize', layoutView);
  // Quitting continues after the window is gone (stopping Immich reports its status):
  // forget the window so nothing talks to a destroyed one and aborts the shutdown.
  // Closing saves the library on the drive first: keep the window, so it can show that this is happening.
  win.on('close', (e) => { if (!quitting && lib?.anyOpen) { e.preventDefault(); app.quit(); } });
  win.on('closed', () => { win = null; closeView(); });
  win.loadFile(path.join(__dirname, '../../src/renderer/index.html'));
}

function handle(channel: string, fn: (...a: any[]) => any) {
  ipcMain.handle(channel, async (_e, ...args) => {
    try { return { ok: true, value: await fn(...args) }; }
    catch (e: any) { return { ok: false, error: e.message, code: e.code, info: e.info }; }
  });
}

app.whenReady().then(() => {
  if (!firstCopy) return;
  nativeTheme.on('updated', () => applyTheme());
  const watcher = new DriveWatcher();
  const secrets = new SecretStore(safeStorage);
  lib = new Library(watcher, secrets);
  storage = new Storage((m) => win?.webContents.send('helper', m));
  const adder = new Adder(lib, gallery, secrets, storage, () => computerPlaces((n) => app.getPath(n)));
  for (const [event, channel] of [['state', 'adding'], ['scan', 'adding-scan'], ['added', 'added'], ['auto', 'automatic']]) adder.on(event, (v) => win?.webContents.send(channel, v));
  lib.on('drives', (cards) => win?.webContents.send('drives', cards));
  phone = new PhoneShare({ login: async (d, u, pin) => (await lib.openProfile(d, u, pin)).token, signedIn: (d) => lib.phoneSignedIn(d) });
  lib.on('drive-lost', (id, network) => { closeView(); if (gallery.source?.driveId === id) gallery.source = null; if (phone.driveId === id) phone.stop(); win?.webContents.send('drive-lost', id, network); });
  lib.on('imports', (s) => win?.webContents.send('imports', s));
  lib.on('upload-list', (id, list) => win?.webContents.send('upload-list', id, list));
  lib.on('imported', (text) => win?.webContents.send('imported', text));
  lib.on('notice', (m) => { if (quitting) problems.push(m); });
  watcher.start();
  lib.net.start();

  handle('drives:list', () => lib.cards());
  const autoPhone = async (driveId: string) => {
    const d = lib.cfg.drives[driveId];
    if (lib.cfg.stack.phoneAlwaysOn && d && !phone.active) await phone.start(driveId, d.port).catch((e) => console.error('phone share', e));
    win?.webContents.send('phone-state', phone.active);
  };
  handle('engine:state', () => engineState());
  handle('engine:setup', () => setupEngine((m) => win?.webContents.send('engine-progress', m)));
  handle('engine:restart', () => restartWindows(process.execPath));
  handle('drives:open', async (fsUuid: string, choice?: 'drive' | 'local') => { const k = await lib.openDrive(fsUuid, choice); await autoPhone(k.id); return k; });
  handle('drives:setup', async (fsUuid: string, name: string, profile: string) => { const k = await lib.setupDrive(fsUuid, name, profile); await autoPhone(k.id); return k; });
  handle('drives:close', async (id: string) => { closeView(); gallery.source = null; if (phone.driveId === id) await phone.stop(); await lib.closeDrive(id); });
  handle('drives:hide', async (id: string) => { if (phone.driveId === id) await phone.stop(); await lib.hideDrive(id); });
  handle('drives:eject', async (fsUuid: string) => { closeView(); gallery.source = null; await phone.stop(); await lib.ejectDrive(fsUuid); });

  handle('net:discover', () => discover());
  handle('net:parse', (address: string) => parseAddress(address));
  handle('net:shares', (host: string, user: string, password: string) => listShares(parseAddress(host).host, user, password));
  handle('net:add', (address: string, user: string, password: string) => lib.addNetworkDrive(address, user, password));
  handle('net:forget', async (id: string) => {
    const k = lib.watcher.current.find((d) => d.fsUuid === id);
    const open = k && lib.knownFor(k);
    if (open && lib.isOpen(open.id) && phone.driveId === open.id) await phone.stop();
    await lib.forgetNetworkDrive(id);
  });

  handle('phone:start', async (driveId: string) => {
    const d = lib.cfg.drives[driveId]; if (!d) throw new Error('Unknown drive.');
    await phone.start(driveId, d.port);
    return { host: phone.host, port: phone.port };
  });
  handle('phone:link', async (driveId: string, userId: string, name: string) => {
    if (phone.driveId !== driveId) throw new Error('Phone sharing is not on for this drive.');
    const { url, expires } = phone.createLink(userId, name, !!lib.cfg.pins[`${driveId}/${userId}`]);
    const qr = await QRCode.toDataURL(url, { margin: 1, width: 320, color: { dark: '#000000', light: '#ffffff' } });
    return { url, qr, expires };
  });
  handle('phone:stop', () => phone.stop());
  handle('phone:appLogin', async (driveId: string, userId: string) => {
    if (phone.driveId !== driveId) throw new Error('Phone sharing is not on for this drive.');
    return { server: `http://${phone.host}:${phone.port}`, ...(await lib.phoneAppLogin(driveId, userId)) };
  });
  handle('phone:status', () => ({ active: phone.active, driveId: phone.driveId, host: phone.host, port: phone.port }));
  handle('drives:rename', (id: string, name: string) => lib.renameDrive(id, name));

  handle('uploads:status', () => lib.importStatus);
  handle('uploads:list', (driveId: string) => lib.uploadList(driveId));
  handle('uploads:thumbs', (driveId: string, ids: string[]) => lib.uploadThumbs(driveId, ids));
  handle('uploads:clear', (driveId: string) => lib.clearUploadHistory(driveId));
  handle('uploads:check', (driveId: string) => lib.checkUploads(driveId));
  handle('uploads:options', (driveId: string) => lib.uploadsOptions(driveId));
  handle('uploads:set', (driveId: string, uploads: any) => lib.setUploads(driveId, uploads));

  handle('profiles:list', (driveId: string) => lib.profiles(driveId));
  handle('profiles:rename', (d: string, u: string, name: string) => lib.renameProfile(d, u, name));
  handle('profiles:add', (d: string, name: string) => lib.addProfile(d, name));
  handle('profiles:setPin', (d: string, u: string, pin: string | null) => lib.setPin(d, u, pin));
  handle('profiles:removeAvatar', (d: string, u: string) => lib.removeAvatar(d, u));
  handle('profiles:pickAvatar', async (d: string, u: string) => {
    const r = await dialog.showOpenDialog(win!, { title: 'Choose a profile picture', properties: ['openFile'], filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp', 'heic'] }] });
    if (r.canceled || !r.filePaths[0]) return false;
    await lib.setAvatar(d, u, r.filePaths[0]);
    return true;
  });
  handle('profiles:open', async (d: string, u: string, pin?: string) => {
    const { url, token } = await lib.openProfile(d, u, pin);
    closeView();
    gallery.source = { driveId: d, userId: u, url, token };
    return { url };
  });
  handle('gallery:close', () => { closeView(); gallery.source = null; });
  handle('gallery:api', (method: string, where: string, body?: unknown) => gallery.api(method, where, body));
  const progress = (p: unknown) => win?.webContents.send('gallery-progress', p);

  handle('add:now', () => ({ state: adder.state, saved: adder.saved(), automatic: adder.automatic() }));
  handle('add:connect', (kind: any, fields: any) => adder.connect(kind, fields));
  handle('add:forget', (id: string) => adder.forget(id));
  handle('add:list', (place: string, dir: string) => adder.list(place, dir));
  handle('add:thumb', (place: string, file: string, size: number) => adder.thumb(place, file, size));
  handle('add:scan', (place: string, picked: any) => adder.scan(place, picked));
  handle('add:stopScan', () => adder.stopScan());
  handle('add:start', (id: string, options: any) => adder.start(id, options));
  handle('add:drop', (paths: string[], album: string | null) => adder.drop(paths, album));
  handle('add:stop', () => adder.stop());
  handle('auto:recent', (id: string) => adder.recent(id));
  handle('auto:set', (id: string, on: boolean) => adder.set(id, on));
  handle('auto:remove', (id: string) => adder.unwatch(id));
  handle('auto:look', () => adder.look());

  handle('gallery:save', async (items: Wanted[]) => {
    const r = await dialog.showOpenDialog(win!, { title: items.length === 1 ? 'Save the original to' : `Save ${items.length} originals to`, buttonLabel: 'Save Here', defaultPath: app.getPath('pictures'), properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return 0;
    return gallery.save(items, r.filePaths[0], progress);
  });
  handle('view:inset', (left: number) => { inset = left; layoutView(); });
  handle('view:open', (where: string, left: number) => showImmich(where, left));
  handle('view:close', () => closeView());
  handle('view:visible', (v: boolean) => { view?.setVisible(v); });

  handle('settings:get', () => lib.getSettings());
  handle('settings:set', async (immich: any, stack: any) => {
    const r = await lib.setSettings(immich, stack);
    if (stack.phoneAlwaysOn && !phone.active) {
      const open = Object.values(lib.cfg.drives).find((d) => lib.isOpen(d.id));
      if (open) await autoPhone(open.id);
    }
    return r;
  });
  handle('settings:current', () => lib.currentImmichConfig());

  gallery.attach(session.defaultSession);
  createWindow();
});

let quitting = false;
const problems: string[] = []; // what went wrong while quitting
app.on('before-quit', (e) => {
  if (quitting) return;
  e.preventDefault(); quitting = true;
  closeView();
  if (lib?.anyOpen) win?.webContents.send('quitting');
  Promise.resolve(phone?.stop()).then(() => lib?.closeAll()).then(() => storage?.stop()).then(stopEngine)
    .catch((err) => console.error('quit', err))
    .finally(() => { if (problems.length) dialog.showErrorBox('Photo Drives', problems.join('\n\n')); app.exit(0); });
});
app.on('window-all-closed', () => app.quit());
