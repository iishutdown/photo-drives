import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { Gallery, freeName, isMedia } from '../main/gallery';

const { layoutSection, rowsOf, GAP } = require('../../src/renderer/gallery/layout.js');
const DAY = 86400000;
const photos = (n: number, day = () => 0) => Array.from({ length: n }, (_, i) => ({ id: String(i), ratio: [1.5, .67, 1.33, 1, 1.78, 3.5, .3][i % 7], time: 20000 * DAY - day.call(null) * DAY - i }));

test('rows are exactly as wide as the page, and only the last one may be shorter', () => {
  for (const width of [320, 777, 1100, 2400]) for (const height of [90, 190, 380]) {
    const rows = rowsOf(photos(200), width, height);
    assert.equal(rows.flatMap((r: any) => r.items).length, 200);
    rows.forEach((r: any, i: number) => {
      const end = r.items.at(-1).x + r.items.at(-1).w;
      if (i < rows.length - 1) assert.ok(Math.abs(end - width) < .01, `row ${i} ends at ${end} of ${width}`); else assert.ok(end <= width + .01);
      assert.ok(r.h > height * .3 && r.h <= height * 1.7, `row ${i} is ${r.h} high, wanted ${height}`);
    });
  }
});

test('a month shows every photo once, in order, with nothing on top of anything else', () => {
  let day = 0;
  const month = photos(300, () => (day += [0, 0, 0, 1, 0, 2][day % 6]));
  const plan = layoutSection(month, 1100, 190);
  const boxes = plan.rows.flatMap((r: any) => r.items.map((i: any) => ({ id: i.a.id, x: i.x, y: r.y, r: i.x + i.w, b: r.y + r.h })));
  assert.deepEqual(boxes.map((b: any) => b.id), month.map((m) => m.id));
  for (const [i, a] of boxes.entries()) {
    assert.ok(a.r <= 1100.01 && a.b <= plan.height);
    for (const b of boxes.slice(i + 1, i + 40)) assert.ok(a.r <= b.x + .01 || b.r <= a.x + .01 || a.b <= b.y + .01 || b.b <= a.y + .01, `${a.id} and ${b.id} overlap`);
  }
  assert.ok(GAP > 0 && plan.heads.length > 1);
});

test('a saved photo never replaces a file that is there', () => {
  const there = new Set([path.join('/x', 'a.jpg'), path.join('/x', 'a (2).jpg')]);
  assert.equal(freeName('/x', 'a.jpg', (p) => there.has(p)), path.join('/x', 'a (3).jpg'));
  assert.equal(freeName('/x', '../../b:c?.jpg', () => false), path.join('/x', 'b_c_.jpg'));
});

test('adding a folder takes its photos and videos only; the window cannot leave the library', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-gallery-'));
  const got: { url?: string; auth?: string; sha?: unknown }[] = [];
  const srv = http.createServer((q, r) => {
    got.push({ url: q.url, auth: q.headers.authorization, sha: q.headers['x-immich-checksum'] });
    q.resume().on('end', () => { r.setHeader('content-type', 'application/json'); r.end(JSON.stringify({ id: String(got.length), status: got.length === 1 ? 'created' : 'duplicate' })); });
  });
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  try {
    fs.mkdirSync(path.join(tmp, 'in', 'deep'), { recursive: true });
    for (const f of ['in/1.JPG', 'in/deep/2.mov', 'in/notes.txt', 'in/.hidden.jpg']) fs.writeFileSync(path.join(tmp, f), f);
    const g = new Gallery();
    await assert.rejects(g.api('GET', '/albums'), /No profile is open/);
    g.source = { driveId: 'd', userId: 'u', url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, token: 't' };
    const r = await g.upload([path.join(tmp, 'in'), path.join(tmp, 'in', 'notes.txt')], () => undefined);
    assert.deepEqual([r.added, r.known, r.failed.map((f) => f.name)], [['1'], ['2'], ['notes.txt']]);
    assert.ok(got.every((x) => x.auth === 'Bearer t' && /^[0-9a-f]{40}$/.test(String(x.sha))));
    for (const bad of ['/../../elsewhere', '@evil.example/', 'x']) await assert.rejects(g.api('GET', bad));
    assert.equal(got.length, 2, 'nothing was sent for addresses outside the library');
    assert.ok(isMedia('a.HEIC') && !isMedia('a.exe'));
  } finally { srv.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});
