// "Add Photos": what is found in a folder, that an original only goes when its copy is good, and addresses.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { Readable } from 'node:stream';
import { AddOptions, addFiles, summary } from '../main/adding';
import { Entry, LocalSource, Source, embeddedThumb, scan, tidy } from '../main/sources';
import { findWebdav, sftpAddress, storageError, webAddress } from '../main/storage';

/** Storage somewhere else, kept in memory. */
class Far implements Source {
  gone: string[] = [];
  constructor(public files: Record<string, { body: Buffer; at: number }>) {}
  private e = (p: string, dir: boolean): Entry => ({ path: p, name: p.split('/').pop()!, dir, size: dir ? 0 : this.files[p].body.length, mtimeMs: dir ? 0 : this.files[p].at });
  async list(dir: string) {
    if (dir.endsWith('broken')) throw new Error('no');
    const at = dir ? dir + '/' : '', out = new Map<string, Entry>();
    for (const p of Object.keys(this.files)) if (p.startsWith(at)) { const rest = p.slice(at.length).split('/'); const full = at + rest[0]; out.set(full, this.e(full, rest.length > 1)); }
    return [...out.values()];
  }
  async stat(p: string) { return this.files[p] ? this.e(p, false) : Object.keys(this.files).some((f) => f.startsWith(p + '/')) ? this.e(p, true) : null; }
  async read(p: string) { return Readable.from([this.files[p].body]); }
  async remove(p: string) { this.gone.push(p); delete this.files[p]; }
  parent(p: string) { return p.split('/').slice(0, -1).join('/'); }
}
const f = (body = crypto.randomBytes(50), at = Date.now() - 3600_000) => ({ body, at });

test('a folder is searched to the bottom, without hidden things and without any photo library', async () => {
  const far = new Far({ 'S/a.jpg': f(), 'S/deep/er/b.MOV': f(), 'S/deep/.c.jpg': f(), 'S/deep/@eaDir/t.jpg': f(), 'S/notes.txt': f(), 'S/broken/x.jpg': f(),
    'S/immich-data/upload/.immich': f(), 'S/immich-data/upload/u/1.jpg': f(), 'S/immich-data/library/.immich': f(), 'S/immich-data/library/me/2.jpg': f() });
  const r = await scan(far, ['S']);
  assert.deepEqual(r.files.map((x) => x.path), ['S/a.jpg', 'S/deep/er/b.MOV']);
  assert.deepEqual([r.other, r.unreadable, r.libraries], [1, 1, 2]);
  // not even when a folder or a file deep inside the library is chosen
  for (const p of ['S/immich-data/upload/u', 'S/immich-data/library/me/2.jpg', 'S/immich-data/upload']) { const x = await scan(far, [p]); assert.deepEqual([x.files.length, x.libraries], [0, 1], p); }
  assert.equal((await scan(far, ['S/deep', 'S/deep/er/b.MOV'])).files.length, 1, 'chosen twice, added once');
  await assert.rejects(scan(far, ['S/broken']), /no/);
  const blind = new Far({ 'S/a.jpg': f() }); blind.stat = async () => { throw new Error('offline'); };
  await assert.rejects(scan(blind, ['S']), /offline/); // not knowing is not a yes
  assert.deepEqual(tidy(await far.list('S')).map((e) => e.name), ['broken', 'deep', 'immich-data', 'a.jpg']);
});

test('on this computer: links are not followed, and a library is recognised there too', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pda-'));
  fs.mkdirSync(path.join(dir, 'x/lib/deep'), { recursive: true });
  for (const n of ['x/1.jpg', 'x/lib/.immich', 'x/lib/deep/2.jpg']) fs.writeFileSync(path.join(dir, n), n);
  if (process.platform !== 'win32') fs.symlinkSync(dir, path.join(dir, 'x/loop'));
  const src = new LocalSource();
  assert.deepEqual((await scan(src, [path.join(dir, 'x')])).files.map((e) => e.name), ['1.jpg']);
  assert.equal((await scan(src, [path.join(dir, 'x/lib/deep')])).libraries, 1);
  await assert.rejects(scan(src, [path.join(dir, 'nope')]), /not there/);
  fs.rmSync(dir, { recursive: true });
});

async function immich(trashed = '') {
  const have = new Map<string, string>();
  const srv = http.createServer(async (q, r) => {
    const parts: Buffer[] = []; for await (const c of q) parts.push(c as Buffer);
    const body = Buffer.concat(parts), send = (v: unknown) => { r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(v)); };
    assert.equal(q.headers.authorization, 'Bearer t');
    if (q.url === '/api/assets/bulk-upload-check') {
      const sum = JSON.parse(String(body)).assets[0].checksum, id = have.get(sum);
      return send({ results: [sum === trashed ? { action: 'reject', reason: 'duplicate', assetId: 'x', isTrashed: true } : id ? { action: 'reject', reason: 'duplicate', assetId: id, isTrashed: false } : { action: 'accept' }] });
    }
    if (q.method === 'POST') {
      const form = await new Response(body, { headers: { 'content-type': q.headers['content-type']! } }).formData();
      const sum = crypto.createHash('sha1').update(Buffer.from(await (form.get('assetData') as File).arrayBuffer())).digest('hex');
      assert.equal(sum, q.headers['x-immich-checksum']);
      if (have.has(sum)) return send({ id: have.get(sum), status: 'duplicate' });
      const id = `id${have.size}`; have.set(sum, id); return send({ id, status: 'created' });
    }
    const id = q.url!.split('/').pop(); send({ originalPath: `/data/${[...have].find(([, i]) => i === id)![0]}` });
  });
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  return { have, url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => srv.close() };
}
const good = async (copies: { file: string; sum: string }[]) => copies.map((c) => c.file === `/data/${c.sum}`);
async function go(far: Far, o: Partial<AddOptions> = {}, check: typeof good | undefined = good, trashed = '') {
  const im = await immich(trashed), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pda-')), done: string[] = [];
  try {
    const r = await addFiles(far, (await scan(far, ['S'])).files, { url: im.url, token: 't', check }, { remove: false, careful: false, tmp, signal: new AbortController().signal, onProgress: () => undefined, onDone: (e) => done.push(e.name), ...o });
    assert.deepEqual(fs.readdirSync(tmp), [], 'nothing is left on the way');
    return { r, done: done.sort(), im };
  } finally { im.close(); fs.rmSync(tmp, { recursive: true }); }
}

test('added once, and originals stay unless asked', async () => {
  const twice = f();
  const far = new Far({ 'S/a.jpg': twice, 'S/b.jpg': f(), 'S/sub/z.jpg': twice });
  const { r, done } = await go(far);
  assert.equal(r.added.length + r.known.length, 3); assert.equal(new Set([...r.added, ...r.known]).size, 2);
  assert.deepEqual([far.gone, r.removed, done], [[], 0, ['a.jpg', 'b.jpg', 'z.jpg']]);
});

test('an original only goes when its copy was read back and is the same', { timeout: 30_000 }, async () => {
  const a = new Far({ 'S/a.jpg': f(), 'S/b.jpg': f() });
  const ok = await go(a, { remove: true });
  assert.deepEqual([a.gone.sort(), ok.r.removed], [['S/a.jpg', 'S/b.jpg'], 2]);
  const bad = new Far({ 'S/a.jpg': f() });
  const no = await go(bad, { remove: true }, async (c) => c.map(() => false));
  assert.deepEqual([bad.gone, no.r.notRemoved, no.done], [[], 1, []]);
  const changed = new Far({ 'S/a.jpg': f() });
  const c = await go(changed, { remove: true }, async (x) => { changed.files['S/a.jpg'] = f(Buffer.from('something else')); return x.map(() => true); });
  assert.deepEqual([changed.gone, c.r.notRemoved], [[], 1]);
  const body = f(), inTrash = new Far({ 'S/a.jpg': body });
  const t = await go(inTrash, { remove: true }, good, crypto.createHash('sha1').update(body.body).digest('hex'));
  assert.deepEqual([inTrash.gone, t.r.trashed], [[], 1]);
});

test('by itself, a file that is still being written waits; one that arrives short is never added', async () => {
  const cut = Buffer.from('ffd8ffe000040000', 'hex');
  assert.equal((await go(new Far({ 'S/a.jpg': f(cut) }), { careful: true })).r.unfinished, 1);
  assert.equal((await go(new Far({ 'S/a.jpg': f(cut, Date.now() - 3 * 86400_000) }), { careful: true })).r.added.length, 1);
  const short = new Far({ 'S/a.jpg': f() }); short.read = async () => Readable.from([Buffer.from('half')]);
  const { r, im } = await go(short);
  assert.deepEqual([r.failed.length, im.have.size], [1, 0]);
  const lost = new Far(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`S/${i}.jpg`, f()]))); let asked = 0;
  lost.read = async () => { asked++; throw new Error('gone'); };
  const l = await go(lost);
  assert.equal(l.r.failed.length, 40); assert.ok(asked < 15, 'it does not try them all when the place is gone');
  assert.match(summary(l.r), /^40 could not be added: .*…$/);
});

test('the small picture inside a photo', () => {
  const thumb = Buffer.from('ffd8aabbccffd9', 'hex'), t = Buffer.alloc(8 + 2 + 12 + 4 + 2 + 24 + 4);
  t.write('MM\0*', 0, 'latin1'); t.writeUInt32BE(8, 4);
  t.writeUInt16BE(1, 8); t.writeUInt16BE(0x112, 10); t.writeUInt16BE(3, 12); t.writeUInt32BE(1, 14); t.writeUInt16BE(6, 18); t.writeUInt32BE(26, 22);
  t.writeUInt16BE(2, 26); [[0x201, t.length], [0x202, thumb.length]].forEach(([tag, v], i) => { const o = 28 + i * 12; t.writeUInt16BE(tag, o); t.writeUInt16BE(4, o + 2); t.writeUInt32BE(1, o + 4); t.writeUInt32BE(v, o + 8); });
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), t, thumb]), len = Buffer.alloc(2); len.writeUInt16BE(body.length + 2);
  const jpg = Buffer.concat([Buffer.from('ffd8ffe1', 'hex'), len, body, Buffer.from('ffda', 'hex'), Buffer.alloc(30)]);
  assert.deepEqual(embeddedThumb(jpg), { data: thumb, turn: 90 });
  for (let n = 0; n < jpg.length; n++) embeddedThumb(jpg.subarray(0, n)); // cut anywhere: no picture, but no error
  assert.equal(embeddedThumb(Buffer.from('not a picture')), null);
});

test('addresses on the internet', async () => {
  assert.equal(webAddress('cloud.example.com').href, 'https://cloud.example.com/');
  assert.throws(() => webAddress('http://cloud.example.com'), /https/); assert.throws(() => webAddress('file:///etc'), /https/);
  assert.equal(webAddress('http://192.168.1.5:8080/dav').port, '8080');
  const next = (async (u: any) => { assert.equal(String(u), 'https://c.example.com/nc/status.php'); return new Response('{"installed":true,"productname":"Nextcloud"}'); }) as typeof fetch;
  assert.deepEqual(await findWebdav('https://c.example.com/nc/index.php/apps/files', next), { address: 'https://c.example.com/nc/remote.php/webdav/', vendor: 'nextcloud' });
  assert.deepEqual(await findWebdav('https://d.example.com/dav', (async () => new Response('<html>')) as any), { address: 'https://d.example.com/dav', vendor: 'other' });
  assert.deepEqual(sftpAddress('sftp://me@files.example.com:2222/'), { address: 'files.example.com', port: 2222, user: 'me' });
  for (const bad of ['', '-oProxyCommand=x', 'a b', 'x:99999']) assert.throws(() => sftpAddress(bad), /not valid/, bad);
});

test('errors say what to do, and never repeat what the server sent', () => {
  const e = (raw: string, kind: any = 'smb', user = '') => storageError(raw, { kind, name: 'Box', user });
  assert.equal(e('couldn\'t connect SMB: response error: The attempted logon is invalid.').message, 'Box asks for a user name and password.');
  assert.equal(e('permission denied', 'smb', 'me').code, 'AUTH'); assert.equal(e('permission denied', 'sftp', 'me').code, 'READONLY');
  assert.equal(e('ssh: handshake failed: ssh: unable to authenticate', 'sftp', 'me').code, 'AUTH');
  assert.equal(e('dial tcp: lookup x: no such host', 'webdav', 'me').code, 'OFFLINE');
  assert.equal(e('ssh: host key mismatch', 'sftp', 'me').code, 'OTHER');
  assert.ok(!e('secret stuff pass=abc').message.includes('abc'));
});
