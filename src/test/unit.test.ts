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
