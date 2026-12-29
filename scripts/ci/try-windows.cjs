// Opens and closes a made-up library with the app's own code on real Windows, and reads the phone list it leaves.
const fs = require('fs'), path = require('path'), zlib = require('zlib'), assert = require('assert');
const { setupEngine, engineState, stopEngine } = require('../../dist/main/engine');
const { DriveStack } = require('../../dist/main/stack');
const say = (m) => console.log(new Date().toISOString().slice(11, 19), m);

function png(w, h) { // a plain picture
  const crc = (b) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; } return ~c >>> 0; };
  const chunk = (t, d) => { const b = Buffer.concat([Buffer.from(t), d]), l = Buffer.alloc(4), c = Buffer.alloc(4); l.writeUInt32BE(d.length); c.writeUInt32BE(crc(b)); return Buffer.concat([l, b, c]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, 120)]);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(Buffer.concat(Array(h).fill(row)))), chunk('IEND', Buffer.alloc(0))]);
}

async function main() {
  let s = engineState(); say('engine: ' + s);
  while (s !== 'ready') { const n = await setupEngine((m) => say('  ' + m)); assert.notEqual(n, 'restart', 'needs a restart'); s = n; }
  const root = process.argv[2]; fs.mkdirSync(path.join(root, 'immich-data'), { recursive: true });
  const drive = { id: 'try-1', name: 'Try', fsUuids: [], port: 8290, dataSubdir: 'immich-data', createdAt: '' };
  const ctx = { me: 'try-pc', remember: () => {}, usePort: (d, p) => { d.port = p || 8290; } };
  const stack = new DriveStack(drive, root);
  await stack.start(false, ctx, (m) => say('  ' + m)); await stack.markOpened(); say('open');
  const api = async (p, body, token) => {
    const form = body instanceof FormData;
    const r = await fetch(`http://127.0.0.1:${drive.port}/api${p}`, { method: 'POST', body: form ? body : JSON.stringify(body), headers: { ...(form ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: `Bearer ${token}` } : {}) } });
    const t = await r.text(); if (!r.ok) throw new Error(`${p} ${r.status} ${t}`); return JSON.parse(t);
  };
  await api('/auth/admin-sign-up', { email: 'try@example.com', password: 'try-password', name: 'Zoé' });
  const { accessToken } = await api('/auth/login', { email: 'try@example.com', password: 'try-password' });
  const f = new FormData(); const at = new Date('2024-05-06T07:08:09Z').toISOString();
  f.set('assetData', new Blob([png(64, 48)]), 'été 1.png'); f.set('deviceAssetId', 'x'); f.set('deviceId', 'x'); f.set('fileCreatedAt', at); f.set('fileModifiedAt', at);
  await api('/assets', f, accessToken); say('uploaded');
  await new Promise((r) => setTimeout(r, 15000));
  const file = path.join(root, 'immich-data', 'photo-drives', 'phone-list.tsv');
  const check = (when) => {
    const t = fs.readFileSync(file, 'utf8'); console.log(`--- ${when}\n${t}---`);
    assert.match(t, /^photo-drives-list\t1\t/); assert.match(t, /\nend\n$/); assert.match(t, /\nU\t.*Zoé/); assert.match(t, /\nA\t.*été 1\.png/);
    assert.doesNotMatch(t, /try@example|try-password/); assert.ok(!fs.existsSync(file + '.part'));
  };
  await stack.writePhoneList(); check('while open');
  fs.rmSync(file); stack.listed = null;
  await stack.close(ctx, {}, (m) => say('  ' + m)); check('after closing');
  assert.ok(fs.statSync(path.join(root, 'immich-data', 'photo-drives', 'library.sql.gz')).size > 1000);
  await stopEngine(); say('ALL GOOD');
}
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
