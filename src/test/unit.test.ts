import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseLsblk, inspectMount } from '../main/drives';
import { deepMerge, hashPin, checkPin } from '../main/store';
import { renderCompose } from '../main/stack';
import { docker } from '../main/docker';

test('lsblk: system disk excluded, usb partition included', () => {
  const j = JSON.stringify({ blockdevices: [
    { name: 'nvme0n1', path: '/dev/nvme0n1', type: 'disk', rm: false, hotplug: false, tran: 'nvme', size: 1, children: [
      { name: 'p5', path: '/dev/nvme0n1p5', uuid: 'a', label: null, fstype: 'ext4', size: 1, mountpoints: ['/'], rm: false, hotplug: false, tran: null, type: 'part' },
      { name: 'p3', path: '/dev/nvme0n1p3', uuid: 'w', label: 'Windows', fstype: 'ntfs', size: 1, mountpoints: [null], rm: false, hotplug: false, tran: null, type: 'part' }] },
    { name: 'sda', path: '/dev/sda', type: 'disk', rm: false, hotplug: true, tran: 'usb', size: 9, children: [
      { name: 'sda1', path: '/dev/sda1', uuid: 'U1', label: 'PHOTOS', fstype: 'ntfs', size: 9, mountpoints: ['/mnt/photos'], rm: false, hotplug: true, tran: null, type: 'part' }] }] });
  const v = parseLsblk(j);
  assert.equal(v.filter((x) => x.removable).length, 1);
  assert.deepEqual(v.find((x) => x.removable)!.mountpoint, '/mnt/photos');
});

test('inspectMount finds immich-data layout and marker', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-'));
  assert.equal(inspectMount(d), null);
  fs.mkdirSync(path.join(d, 'immich-data/library'), { recursive: true });
  fs.writeFileSync(path.join(d, 'immich-data/library/.immich'), '');
  assert.deepEqual(inspectMount(d), { markerId: null, dataSubdir: 'immich-data' });
  fs.writeFileSync(path.join(d, '.photo-drives.json'), JSON.stringify({ id: 'abc', dataSubdir: 'immich-data' }));
  assert.deepEqual(inspectMount(d), { markerId: 'abc', dataSubdir: 'immich-data' });
});

test('deepMerge keeps untouched keys', () => {
  assert.deepEqual(deepMerge({ a: { b: 1, c: 2 }, d: [1] }, { a: { c: 3 }, d: [2] }), { a: { b: 1, c: 3 }, d: [2] });
});

test('pins', () => {
  const r = hashPin('1234');
  assert.ok(checkPin('1234', r)); assert.ok(!checkPin('1235', r));
});

test('compose gpu toggles cuda image', () => {
  assert.match(renderCompose({ gpu: true }), /machine-learning:v4\.0\.0-cuda/);
  assert.doesNotMatch(renderCompose({ gpu: false }), /cuda|nvidia/);
});

test('hasDatabase: empty dir false, unreadable/non-empty true', async () => {
  const { hasDatabase, stackPaths } = await import('../main/stack');
  process.env.PHOTO_DRIVES_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'pdh-'));
  const p = stackPaths('x').postgres;
  assert.equal(hasDatabase('x'), false);
  fs.mkdirSync(p, { recursive: true });
  assert.equal(hasDatabase('x'), false);
  fs.mkdirSync(path.join(p, '18', 'docker'), { recursive: true });
  fs.chmodSync(path.join(p, '18', 'docker'), 0o700);
  assert.equal(hasDatabase('x'), true);
});

test('secret store: file fallback round-trips, keyring preferred when available', async () => {
  const { SecretStore } = await import('../main/secrets');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pds-'));
  const none = { isEncryptionAvailable: () => false, encryptString: () => { throw new Error('x'); }, decryptString: () => { throw new Error('x'); } };
  const s1 = new SecretStore(none, path.join(dir, 'secrets.bin'));
  s1.set('a', '1'); s1.setMany({ b: '2' });
  assert.equal(new SecretStore(none, path.join(dir, 'secrets.bin')).get('b'), '2');
  assert.equal((fs.statSync(path.join(dir, 'secret.key')).mode & 0o777), 0o600);
  const fake = { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() };
  const s2 = new SecretStore(fake, path.join(dir, 'secrets.bin'));
  assert.equal(s2.get('a'), '1');      // still reads the file-encrypted data
  s2.set('c', '3');                    // rewrites with the keyring
  assert.equal(fs.readFileSync(path.join(dir, 'secrets.bin'))[0], 0x4b);
  assert.equal(s2.get('c'), '3');
});

test('easy passwords and tuning migration', async () => {
  const st = await import('../main/store');
  for (let i = 0; i < 50; i++) assert.ok(st.isEasyPassword(st.easyPassword()));
  assert.ok(!st.isEasyPassword('aB3_xYz'));
  process.env.PHOTO_DRIVES_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'pdt-'));
  fs.writeFileSync(path.join(process.env.PHOTO_DRIVES_HOME, 'config.json'), JSON.stringify({ drives: {}, immichSettings: { trash: { days: 60 } }, stack: { gpu: true }, pins: {} }));
  const c = st.loadConfig();
  assert.equal(c.tuned, st.TUNING_VERSION);
  assert.equal((c.immichSettings as any).trash.days, 60);           // user choices kept
  assert.equal((c.immichSettings as any).job.smartSearch.concurrency, 4);
});

test('docker answers each question when it appears', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-'));
  fs.writeFileSync(path.join(dir, 'docker'), '#!/bin/sh\n[ "$1" = info ] && exit 0\nprintf "Password? "; read a; sleep 0.2; printf "Sessions? "; read b; echo "got [$a] [$b]"\n', { mode: 0o755 });
  const old = process.env.PATH; process.env.PATH = `${dir}:${old}`;
  t.after(() => { process.env.PATH = old; });
  const out = await docker(['x'], { timeoutMs: 5000, answers: [{ when: /Password/, send: '\n' }, { when: /Sessions/, send: 'n\n' }] });
  assert.match(out, /got \[\] \[n\]/);
});

test('network addresses: every way of writing them', async () => {
  const { parseAddress, showAddress } = await import('../main/network');
  const want = { host: '192.168.1.254', share: 'Disque dur', path: 'Photos/2024', user: '' };
  assert.deepEqual(parseAddress('\\\\192.168.1.254\\Disque dur\\Photos\\2024'), want);
  assert.deepEqual(parseAddress('smb://192.168.1.254:445/Disque%20dur/Photos/2024/'), want);
  assert.deepEqual(parseAddress(' //192.168.1.254/Disque dur/Photos/2024'), want);
  assert.equal(showAddress(want), '\\\\192.168.1.254\\Disque dur\\Photos\\2024');
  assert.deepEqual(parseAddress('smb://freebox:x@Freebox-Server.local/usb'), { host: 'Freebox-Server.local', share: 'usb', path: '', user: 'freebox' });
  assert.deepEqual(parseAddress('http://mafreebox.freebox.fr/login.php'), { host: 'mafreebox.freebox.fr', share: '', path: '', user: '' });
  for (const bad of ['', 'a b', '//host/usb/../..', 'host,uid=0/usb']) assert.throws(() => parseAddress(bad));
});

test('network mount options: guest, login with commas, library folder', async () => {
  const { mountOptions } = await import('../main/network');
  const a = { host: 'box', share: 'usb disk', path: '', user: '' };
  const guest = mountOptions(a, '', '10.0.0.1', 'immich-data', { uid: 1000, gid: 1000 });
  assert.equal(guest.device, '//box/usb disk/immich-data');
  assert.match(guest.o, /^addr=10\.0\.0\.1,guest,uid=1000,gid=1000,/);
  assert.equal(mountOptions(a, '', '10.0.0.1', '.').device, '//box/usb disk');
  assert.match(mountOptions({ ...a, user: 'me' }, 'p,uid=0', '10.0.0.1').o, /username=me,password=p,,uid=0,/);
});

test('network mount errors are explained and never show the password', async () => {
  const { mountError } = await import('../main/network');
  const a = { host: 'box', share: 'usb', path: '', user: 'me' };
  const raw = (why: string) => `failed to mount local volume: mount //box/usb:/x, data: addr=1.1.1.1,username=me,password=********,,permission denied SECRET,noperm: ${why}`;
  assert.equal(mountError(raw('permission denied'), a).code, 'AUTH');
  assert.equal(mountError(raw('no such file or directory'), a).code, 'NOSHARE');
  assert.equal(mountError(raw('host is down'), a).code, 'OFFLINE');
  assert.equal(mountError('host is down', a).code, 'OFFLINE');
  const other = mountError(raw('something else'), a);
  assert.equal(other.code, 'OTHER'); assert.doesNotMatch(other.message, /SECRET/);
});

test('network drive probe: marker, plain Immich library, empty drive', async () => {
  const { parseProbe } = await import('../main/network');
  const df = '//box/usb disk 1000 400 600 40% /d\n';
  assert.deepEqual(parseProbe(`{"id":"15fb47d6","dataSubdir":"immich-data"}\n@@\nimmich-data\n@@\n${df}`),
    { layout: { markerId: '15fb47d6', dataSubdir: 'immich-data' }, sizeBytes: 1024000, freeBytes: 614400 });
  assert.deepEqual(parseProbe(`\n@@\n.\n@@\n${df}`).layout, { markerId: null, dataSubdir: '.' });
  assert.equal(parseProbe(`\n@@\n@@\n${df}`).layout, null);
  assert.equal(parseProbe(`{"id":"../../x","dataSubdir":"../y"}\n@@\n@@\n${df}`).layout, null);
});

test('share list and home addresses', async () => {
  const { parseGioShares, homeAddresses } = await import('../main/network');
  assert.deepEqual(parseGioShares('smb://1.2.3.4/._usb%20disk\nsmb://1.2.3.4/._IPC$\nsmb://1.2.3.4/._guest\n'), ['guest', 'usb disk']);
  const i = (address: string, internal = false) => [{ address, family: 'IPv4', internal } as any];
  const all = homeAddresses({ lo: i('127.0.0.1', true), wlp4s0: i('192.168.1.149'), docker0: i('172.17.0.1'), eth1: i('8.8.8.8') });
  assert.equal(all.length, 253); assert.ok(all.includes('192.168.1.254')); assert.ok(!all.includes('192.168.1.149'));
});

test('network drive in use survives one missed check, not two', async () => {
  const { NetworkWatcher } = await import('../main/network');
  const d: any = { id: 'net:1', host: 'box', share: 'usb', path: '', user: '', layout: null, sizeBytes: 1, freeBytes: 1 };
  let up = true;
  const w = new NetworkWatcher(() => [d], async () => up);
  const mounted = () => w.drives()[0].mountpoint;
  await w.check(); assert.equal(mounted(), 'net:1');
  w.use('net:1', async () => true); up = false;
  await w.check(); assert.equal(mounted(), 'net:1');
  await w.check(); assert.equal(mounted(), null);
  w.release('net:1'); up = true; await w.check(); assert.equal(mounted(), 'net:1');
});

test('network drive pulled out of a router that stays on is noticed', async () => {
  const { NetworkWatcher } = await import('../main/network');
  const d: any = { id: 'net:1', host: 'box', share: 'usb', path: '', user: '', layout: null, sizeBytes: 1, freeBytes: 1 };
  const w = new NetworkWatcher(() => [d], async () => true);
  await w.check(); w.use('net:1', async () => false);
  for (let i = 0; i < 3; i++) await w.check();
  assert.equal(w.drives()[0].mountpoint, null);
});

test('compose uses the network volume for photos', () => {
  const y = renderCompose({ gpu: false, photosVolume: 'photodrives-net-abc' });
  assert.match(y, /- photos:\/data/); assert.match(y, /external: true\n    name: photodrives-net-abc/);
  assert.match(renderCompose({ gpu: false }), /source: \$\{UPLOAD_LOCATION\}\n\s+target: \/data\n\s+bind:\n\s+create_host_path: false/);
});

test('windows: only external drives, with one or several in the list', async () => {
  const { parseWindowsVolumes } = await import('../main/drives');
  const v = (DriveLetter: string, Bus: string, DriveType = 'Fixed', FileSystem = 'NTFS') => ({ DriveLetter, Bus, DriveType, FileSystem, FileSystemLabel: 'x', Size: 9, UniqueId: `\\\\?\\Volume{${DriveLetter}}\\` });
  assert.deepEqual(parseWindowsVolumes(JSON.stringify(v('C', 'NVMe'))).map((x) => x.removable), [false]);
  const all = parseWindowsVolumes(JSON.stringify([v('C', 'USB'), v('D', 'SATA'), v('E', 'USB'), v('F', '', 'Removable'), v('G', '', 'CD-ROM', '')]));
  assert.deepEqual(all.filter((x) => x.removable).map((x) => x.mountpoint), ['E:\\', 'F:\\']);
  assert.deepEqual(parseWindowsVolumes(''), []);
});

test('windows: paths, packed commands, setup steps and the Linux image', async () => {
  const e = await import('../main/engine');
  assert.equal(e.enginePath('E:\\immich-data'), '/mnt/pd/e/immich-data');
  assert.equal(e.enginePath('E:\\.'), '/mnt/pd/e');
  assert.equal(e.enginePath('C:\\Users\\Zoé B\\x.yml'), '/mnt/pd/c/Users/Zoé B/x.yml');
  const argv = ['psql', '-c', `select "a b" from 'x' where $1 \\ é;`, ''];
  const packed = e.wslCommand(argv)[1].pop()!;
  assert.match(packed, /^[A-Za-z0-9+/=]+$/);
  assert.deepEqual(Buffer.from(packed, 'base64').toString().split('\0').slice(0, -1), argv);
  const st = (wslInstalled: boolean, saved: object, bootedAt = 100) => e.nextState({ wslInstalled, saved, bootedAt });
  assert.equal(st(false, {}), 'wsl');
  assert.equal(st(true, { restartNeededSince: 200 }), 'restart');
  assert.equal(st(true, { restartNeededSince: 50 }), 'engine');
  assert.equal(st(true, { version: e.ENGINE_VERSION }), 'ready');
  const h = (c: string) => c.repeat(64);
  assert.deepEqual(e.pickImage(`${h('a')} *ubuntu-base-24.04.9-base-amd64.tar.gz\n${h('b')} *ubuntu-base-24.04.10-base-amd64.tar.gz\n${h('c')} *ubuntu-base-24.04.11-base-arm64.tar.gz\n`),
    { file: 'ubuntu-base-24.04.10-base-amd64.tar.gz', sha256: h('b') });
});

test('which copy of the library opens', async () => {
  const { decideSource, parseInfo, backupDate } = await import('../main/save');
  const info = (o = {}) => parseInfo(JSON.stringify({ saveId: 's2', computer: 'other', savedAt: 'x', assets: 3, ...o }));
  const go = (o: object) => { try { return decideSource({ hasDb: true, info: null, backup: null, me: 'me', ...o } as any); } catch (e: any) { return e.info.kind; } };
  // never saved on the drive
  assert.equal(go({ hasDb: false }), 'local');
  assert.equal(go({}), 'local');
  assert.throws(() => decideSource({ hasDb: false, info: null, backup: null, hasPhotos: true, me: 'me' }), /has photos/); // never start an empty library over them
  assert.equal(go({ hasDb: false, backup: 'b' }), 'OLD_BACKUP');
  assert.equal(go({ hasDb: false, backup: 'b', choice: 'drive' }), 'backup');
  assert.equal(go({ hasDb: false, backup: 'b', info: info({ saveId: '' }) }), 'OLD_BACKUP');
  // saved
  assert.equal(go({ info: info(), hasDb: false }), 'save');
  assert.equal(go({ info: info(), sync: { saveId: 's2', clean: true } }), 'local');
  assert.equal(go({ info: info(), sync: { saveId: 's2', clean: false } }), 'local');
  assert.equal(go({ info: info(), sync: { saveId: 's1', clean: true } }), 'save');
  // both changed: never decide alone
  for (const sync of [undefined, { saveId: 's1', clean: false }]) {
    assert.equal(go({ info: info(), sync }), 'CONFLICT');
    assert.equal(go({ info: info(), sync, choice: 'local' }), 'local');
    assert.equal(go({ info: info(), sync, choice: 'drive' }), 'save');
  }
  // left open elsewhere, or here
  assert.equal(go({ info: info({ openBy: { id: 'other', name: 'PC' } }), hasDb: false }), 'NOT_CLOSED');
  assert.equal(go({ info: info({ openBy: { id: 'other', name: 'PC' } }), hasDb: false, choice: 'drive' }), 'save');
  assert.equal(go({ info: info({ openBy: { id: 'me', name: 'PC' } }), sync: { saveId: 's2', clean: false } }), 'local');
  assert.equal(parseInfo('{"half'), null);
  assert.equal(backupDate('immich-db-backup-20261221T020000-v4.0.0-pg18.sql.gz'), '2026-12-21T02:00:00');
});

test('a library keeps the port of the computer that knew it first', async () => {
  const { libraryPort, parseInfo } = await import('../main/save');
  const linux = { port: 2284, createdAt: '2026-12-20T10:00:00.000Z' }, pc = { port: 2286, createdAt: '2026-12-21T10:00:00.000Z' };
  const saved = (port: unknown) => parseInfo(JSON.stringify({ saveId: 's', port }));
  assert.equal(libraryPort(pc, null).port, 2286);
  const byPc = libraryPort(pc, saved(undefined));
  const byLinux = libraryPort(linux, saved(byPc)); // the PC wrote its own first: the older one still wins
  assert.equal(byLinux.port, 2284);
  assert.deepEqual(libraryPort(pc, saved(byLinux)), byLinux);
  for (const port of [80, 2284.5, '2284', 60000]) assert.equal(libraryPort(pc, saved({ port, since: '2020' })).port, 2286);
});

test('a phone signing in through the proxy is noticed, a refused one is not', async () => {
  const http = await import('node:http');
  const { PhoneShare } = await import('../main/phone');
  const immich = http.createServer((q, r) => { r.statusCode = q.headers['x-good'] ? 201 : 401; r.end('{}'); });
  await new Promise<void>((r) => immich.listen(0, '127.0.0.1', r));
  const seen: string[] = [];
  const phone = new PhoneShare({ login: async () => 'token', signedIn: (d) => seen.push(d) });
  const port = (immich.address() as any).port, listen = 18283;
  await phone.start('d1', port, listen);
  try {
    const send = (path: string, headers = {}) => fetch(`http://127.0.0.1:${listen}${path}`, { method: 'POST', headers, redirect: 'manual' });
    await send('/api/auth/login');
    await send('/api/assets', { 'x-good': '1' });
    assert.deepEqual(seen, []);
    assert.equal((await send('/api/auth/login', { 'x-good': '1' })).status, 201);
    assert.deepEqual(seen, ['d1']);
    const url = new URL(phone.createLink('u', 'Me', false).url);
    assert.equal((await fetch(`http://127.0.0.1:${listen}${url.pathname}${url.search}`, { redirect: 'manual' })).status, 302);
    assert.deepEqual(seen, ['d1', 'd1']);
  } finally { await phone.stop(); immich.close(); }
});

test('windows: shares listed by smbclient', async () => {
  const { parseSmbShares } = await import('../main/network');
  assert.deepEqual(parseSmbShares('Disk|usb disk|x\nDisk|C$|\nIPC|IPC$|\nDisk|Films|\n', false), ['Films', 'usb disk']);
  assert.deepEqual(parseSmbShares('IPC|IPC$|\n', false), []);
  assert.throws(() => parseSmbShares('session setup failed: NT_STATUS_LOGON_FAILURE', false), (e: any) => e.code === 'AUTH');
  assert.throws(() => parseSmbShares('NOTOOL', false), (e: any) => e.code === 'NOLIST');
});
