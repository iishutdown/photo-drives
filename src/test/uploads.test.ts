// The phone uploads folder: what counts as a finished file, and that nothing is deleted without a good copy.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { Line, dateOf, isComplete, run } from '../importer/run';
import { checkFolder, describe, importProgram, parseUploads } from '../main/importer';
import { parseInfo } from '../main/save';
import { Uploads } from '../main/upload-list';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pdu-'));
const box = (type: string, body: Buffer) => { const h = Buffer.alloc(8); h.writeUInt32BE(8 + body.length); h.write(type, 4, 'latin1'); return Buffer.concat([h, body]); };
const noise = (n: number) => Buffer.from(Array.from({ length: n }, (_, i) => (i * 31 + 7) % 251));
/** A picture whose header holds a small preview with its own end mark, like phones make. */
const jpeg = (body = noise(5000)) => Buffer.concat([Buffer.from('ffd8ffe1000affd8001122ffd9', 'hex').subarray(0, 14), Buffer.from('ffda0004aabb', 'hex'), body, Buffer.from('ffd9', 'hex')]);
const SAMPLES: Record<string, Buffer> = {
  'a.JPG': (() => { const seg = Buffer.from('ffd80011ffd9', 'hex'); const len = Buffer.alloc(2); len.writeUInt16BE(seg.length + 2); return Buffer.concat([Buffer.from('ffd8ffe1', 'hex'), len, seg, jpeg().subarray(jpeg().indexOf('ffda', 0, 'hex'))]); })(),
  'b.HEIC': Buffer.concat([box('ftyp', Buffer.from('heic0000')), box('meta', noise(300)), box('mdat', noise(6000))]),
  'c.MOV': Buffer.concat([box('ftyp', Buffer.from('qt  0000')), box('mdat', noise(6000)), box('moov', noise(400))]),
  'd.png': Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), ...['IHDR', 'IDAT', 'IEND'].map((t) => { const b = t === 'IEND' ? Buffer.alloc(0) : noise(900); const n = Buffer.alloc(4); n.writeUInt32BE(b.length); return Buffer.concat([n, Buffer.from(t), b, noise(4)]); })]),
};

test('a cut-off or not yet filled photo or video is never taken for a finished one', () => {
  const dir = tmp();
  for (const [name, whole] of Object.entries(SAMPLES)) {
    const f = path.join(dir, name);
    fs.writeFileSync(f, whole);
    assert.equal(isComplete(f), true, name);
    for (let n = 0; n < whole.length; n += 37) {
      fs.writeFileSync(f, whole.subarray(0, n));
      assert.equal(isComplete(f), false, `${name} cut at ${n}`);
      if (whole.length - n < 4096) continue;
      fs.writeFileSync(f, Buffer.concat([whole.subarray(0, n), Buffer.alloc(whole.length - n)]));
      assert.equal(isComplete(f), false, `${name} empty after ${n}`);
    }
  }
});

test('a photo without a date gets the one in its name', () => {
  const at = Date.parse('2026-12-22T12:42:16Z');
  const local = (...a: [number, number, number, number, number, number]) => new Date(...a).getTime();
  assert.equal(dateOf('20230227_161133_Original.JPG', at).getTime(), local(2023, 1, 27, 16, 11, 33));
  assert.equal(dateOf('IMG-20211206-WA0005~2_Original.JPG', at).getTime(), local(2021, 11, 6, 12, 0, 0));
  assert.equal(dateOf('Screenshot 2024-01-05 at 10.20.30.png', at).getTime(), local(2024, 0, 5, 10, 20, 30));
  for (const n of ['IMG_0179.HEIC', '12345678901234.jpg', '20231340_1.jpg', 'VID_20990101_000000.mp4']) assert.equal(dateOf(n, at).getTime(), at, n);
});

/** Just enough of Immich: keeps uploads under `data`, and can be told to go wrong. */
async function fakeImmich(data: string, wrong: { damage?: boolean; trashed?: string; down?: boolean } = {}) {
  const assets = new Map<string, { sum: string; originalPath: string }>();
  const server = http.createServer(async (q, r) => {
    const parts: Buffer[] = []; for await (const c of q) parts.push(c as Buffer);
    const body = Buffer.concat(parts), send = (v: unknown, code = 200) => { r.statusCode = code; r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(v)); };
    if (q.url === '/api/server/media-types') return send({ image: ['.jpg', '.heic', '.png'], video: ['.mov'], sidecar: ['.xmp'] });
    if (wrong.down) return send({ message: 'no' }, 500);
    if (q.url === '/api/assets/bulk-upload-check') {
      const sum = JSON.parse(String(body)).assets[0].checksum;
      const have = [...assets].find(([, a]) => a.sum === sum);
      return send({ results: [sum === wrong.trashed ? { action: 'reject', reason: 'duplicate', assetId: 'x', isTrashed: true } : have ? { action: 'reject', reason: 'duplicate', assetId: have[0], isTrashed: false } : { action: 'accept' }] });
    }
    if (q.url === '/api/assets') {
      const form = await new Response(body, { headers: { 'content-type': q.headers['content-type']! } }).formData();
      const file = Buffer.from(await (form.get('assetData') as File).arrayBuffer()), id = crypto.randomUUID();
      const sum = crypto.createHash('sha1').update(file).digest('hex');
      if (wrong.damage) file[100] ^= 1;
      fs.mkdirSync(path.join(data, 'upload'), { recursive: true }); fs.writeFileSync(path.join(data, 'upload', id), file);
      assets.set(id, { sum, originalPath: `/data/upload/${id}` });
      return send({ id, status: 'created' }, 201);
    }
    return send(assets.get(q.url!.split('/').pop()!) || {}, 200);
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${(server.address() as any).port}`, close: () => server.close() };
}

async function tryImport(wrong: Parameters<typeof fakeImmich>[1] = {}, during?: (folder: string) => void) {
  const drive = tmp(), folder = path.join(drive, 'Free app uploaded'), data = path.join(drive, 'immich-data');
  fs.mkdirSync(path.join(folder, 'Favorites'), { recursive: true });
  for (const [n, b] of Object.entries(SAMPLES)) fs.writeFileSync(path.join(folder, 'Favorites', n), b);
  const immich = await fakeImmich(data, wrong);
  const lines: Line[] = [];
  const p = run({ url: immich.url, token: 't', folder, data, quietMs: 150 }, (l) => lines.push(l));
  if (during) setTimeout(() => during(folder), 50);
  await p; immich.close();
  const list = new Uploads(path.join(drive, 'pc', 'uploads.json')); lines.forEach((l) => list.take(l)); list.finish();
  const states = Object.fromEntries(list.list().items.map((i) => [i.name, i.state]));
  const remembered = new Uploads(path.join(drive, 'pc', 'uploads.json')).list();
  const cleared = new Uploads(path.join(drive, 'pc', 'uploads.json')); cleared.clearHistory();
  assert.equal(new Uploads(path.join(drive, 'pc', 'uploads.json')).list().items.length, 0); // it stays empty after a restart
  return { lines, list, states, remembered, left: fs.readdirSync(folder, { recursive: true }).map(String).filter((f) => f !== 'Favorites').sort(), end: lines.pop() as Extract<Line, { type: 'end' }>, folder };
}
const ALL = Object.keys(SAMPLES).map((n) => path.join('Favorites', n)).sort();
const linux = { skip: process.platform === 'win32' }; // it always runs in a Linux container

test('photos leave the folder once their copy is good', linux, async () => {
  const r = await tryImport();
  assert.deepEqual(r.left, []); assert.equal(r.end.moved, 4);
  assert.deepEqual(r.lines.filter((l) => l.type === 'item' && l.index === 0).map((l) => (l as any).state), ['checking', 'copying', 'verifying', 'moved']);
  assert.deepEqual(r.states, Object.fromEntries(ALL.map((f) => [f, 'moved'])));
  assert.deepEqual(r.remembered.counts, { waiting: 0, done: 4, kept: 0 }); // after the app was closed
  assert.ok(r.remembered.items.every((i) => i.id && r.list.has(i.id)));
});
test('nothing leaves the folder when the copy is damaged or Immich fails', linux, async () => {
  const a = await tryImport({ damage: true });
  assert.deepEqual(a.left, ALL); assert.equal(a.end.kept.different, 4);
  const b = await tryImport({ down: true });
  assert.ok(ALL.every((f) => b.states[f] === 'failed'));
  assert.deepEqual(b.left, ALL); assert.equal(b.end.kept.failed, 4); assert.ok(b.end.error);
});
test('a file that is still growing, and one from the trash, stay', linux, async () => {
  const trashed = crypto.createHash('sha1').update(SAMPLES['d.png']).digest('hex');
  const r = await tryImport({ trashed }, (f) => fs.appendFileSync(path.join(f, 'Favorites', 'a.JPG'), 'more'));
  assert.deepEqual(r.left, [path.join('Favorites', 'a.JPG'), path.join('Favorites', 'd.png')]);
  assert.deepEqual(r.list.list().items.map((i) => i.state).sort(), ['moved', 'moved', 'trashed', 'unfinished']);
  assert.equal(r.end.kept.unfinished, 1); assert.equal(r.end.kept.trashed, 1); assert.equal(r.end.moved, 2);
});

test('the library itself can never be the uploads folder', () => {
  assert.equal(checkFolder('Free app uploaded/', 'immich-data'), 'Free app uploaded');
  assert.equal(checkFolder('a\\b', 'immich-data'), 'a/b');
  for (const f of ['', '/', '..', 'a/../immich-data', 'immich-data', 'Immich-Data/upload', '.hidden']) assert.throws(() => checkFolder(f, 'immich-data'), /can't be used/, f);
  assert.throws(() => checkFolder('data', 'data/immich')); assert.throws(() => checkFolder('upload/x', '.'));
  assert.equal(parseUploads({ folder: 'immich-data', userId: 'u' }, 'immich-data'), null);
});

test('the uploads folder travels with the library, and the program carries its job', () => {
  const uploads = { folder: 'Free app uploaded', userId: 'u' };
  assert.deepEqual(parseInfo(JSON.stringify({ saveId: 'x', uploads }))!.uploads, uploads);
  const code = importProgram({ url: 'http://x', token: 'to"ken', folder: "/drive/L'été", data: '/drive/immich-data', quietMs: 1 });
  assert.ok(code.includes('"to\\"ken"')); assert.doesNotThrow(() => new Function('require', 'exports', 'process', code.replace(/^run\(/m, '(() => 0)(').replace(/\.catch\(/, '?.catch(')));
});

test('the summary says what stayed and why', () => {
  const end = { type: 'end' as const, moved: 1, duplicates: 2, other: 0, kept: { unfinished: 1, trashed: 0, different: 0, failed: 0 } };
  assert.equal(describe(end, 'F'), '1 item moved from "F" into your library. 2 were already in your library, so the extra copies were removed. 1 is not completely uploaded yet and stayed in the folder.');
  assert.equal(describe({ ...end, moved: 0, duplicates: 0, kept: { ...end.kept, unfinished: 0 } }, 'F'), '');
});

test('the upload list: what happens now first, an interrupted run is not lost, long lists are cut', () => {
  const u = new Uploads(path.join(tmp(), 'u.json'));
  const files = Array.from({ length: 700 }, (_, i) => ({ name: `p${String(i).padStart(3, '0')}.jpg`, size: 1, mtimeMs: 1 }));
  u.take({ type: 'found', files });
  u.take({ type: 'item', index: 0, state: 'moved', id: 'a' }); u.take({ type: 'item', index: 1, state: 'trashed' }); u.take({ type: 'item', index: 600, state: 'copying' });
  const l = u.list();
  assert.deepEqual(l.items.slice(0, 3).map((i) => i.state), ['copying', 'trashed', 'found']);
  assert.deepEqual([l.items.length, l.more, l.counts], [500, 200, { waiting: 698, done: 1, kept: 1 }]);
  u.finish(); assert.equal(u.list().counts.kept, 699);
  u.take({ type: 'found', files: files.slice(5, 7) }); // the next look: only what is still in the folder
  assert.deepEqual(u.list().counts, { waiting: 2, done: 1, kept: 0 });
  u.clearHistory(); // in the middle of a run: what is on its way stays, and is still followed
  assert.deepEqual(u.list().counts, { waiting: 2, done: 0, kept: 0 });
  u.take({ type: 'item', index: 0, state: 'moved', id: 'b' }); assert.equal(u.list().counts.done, 1);
});
