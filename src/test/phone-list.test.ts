// The list for the iPhone app: what is in it, what must never be, and that it can't get in the way of closing a drive.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { LIST_FORMAT, LIST_SCRIPT, listSql } from '../main/phone-list';
import { DriveStack, POSTGRES_IMAGE } from '../main/stack';

const id = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
const ME = id(1), HER = id(2), GONE = id(3);

/** The parts of Immich's tables that the list reads, with things in them that must stay out. */
const LIBRARY = `
create type v as enum ('archive', 'timeline', 'hidden', 'locked');
create table "user" (id uuid, name text, email text, password text, "pinCode" text, "avatarColor" text, "profileImagePath" text, "createdAt" timestamptz, "deletedAt" timestamptz);
insert into "user" values ('${ME}', E'Me\\tand tab', 'me@secret.example', 'SECRET-PASSWORD', 'SECRET-PIN', null, '/data/profile/me.png', '2020-01-01', null),
  ('${HER}', 'Her', 'her@secret.example', 'SECRET-PASSWORD', null, 'pink', '', '2021-01-01', null), ('${GONE}', 'Gone', '', '', null, null, '', '2019-01-01', now());
create table partner ("sharedById" uuid, "sharedWithId" uuid, "inTimeline" bool);
insert into partner values ('${HER}', '${ME}', true);
create table album (id uuid, "albumName" text, description text, "order" text, "albumThumbnailAssetId" uuid, "isPinned" bool, "createdAt" timestamptz, "deletedAt" timestamptz);
insert into album values ('${id(20)}', 'Old', '', 'desc', null, false, '2020-01-01', now()), ('${id(21)}', 'Sea', E'two\\nlines', 'asc', '${id(10)}', true, '2021-01-01', null), ('${id(22)}', 'Plain', null, 'desc', null, false, '2022-01-01', null);
create table album_user ("albumId" uuid, "userId" uuid, role text);
insert into album_user values ('${id(21)}', '${ME}', 'owner'), ('${id(21)}', '${HER}', 'viewer');
create table person ("personGroupId" uuid, "ownerId" uuid, name text, "isHidden" bool, "isFavorite" bool, "thumbnailPath" text, "birthDate" date);
insert into person values ('${id(30)}', '${ME}', 'Zoé', false, true, '/data/thumbs/face.jpeg', '2000-02-03');
create table stack (id uuid, "primaryAssetId" uuid);
insert into stack values ('${id(40)}', '${id(10)}');
create table asset (id uuid, "ownerId" uuid, type text, visibility v, "localDateTime" timestamptz, "fileCreatedAt" timestamptz, width int, height int, duration int, "isFavorite" bool,
  "deletedAt" timestamptz, "originalFileName" text, checksum bytea, thumbhash bytea, "originalPath" text, "livePhotoVideoId" uuid, "stackId" uuid, "isOffline" bool);
insert into asset values
  ('${id(10)}', '${ME}', 'IMAGE', 'timeline', '2024-05-06 09:08:07+00', '2024-05-06 07:08:07+00', 400, 300, null, true, null, 'a\\b.HEIC', '\\x0102030405060708090a', '\\xaabbccddee', '/data/library/me/a.HEIC', '${id(11)}', '${id(40)}', false),
  ('${id(11)}', '${ME}', 'VIDEO', 'hidden', '2024-05-06 09:08:07+00', '2024-05-06 07:08:07+00', 400, 300, 2000, false, null, 'a.MOV', '\\x02', null, '/data/library/me/a.MOV', null, null, false),
  ('${id(12)}', '${ME}', 'IMAGE', 'locked', '2024-05-07', '2024-05-07', 1, 1, null, false, null, 'LOCKED.jpg', '\\x03', null, '/data/library/me/LOCKED.jpg', null, null, false),
  ('${id(13)}', '${HER}', 'VIDEO', 'archive', '2023-01-01', '2023-01-01', 1, 2, 61000, false, now(), 'b.mp4', '\\x04', null, '/mnt/elsewhere/b.mp4', null, '${id(40)}', false),
  ('${id(14)}', '${ME}', 'IMAGE', 'timeline', '2022-01-01', '2022-01-01', 1, 1, null, false, null, 'OFFLINE.jpg', '\\x05', null, '/data/x', null, null, true);
create table album_asset ("albumId" uuid, "assetId" uuid);
insert into album_asset values ('${id(20)}', '${id(10)}'), ('${id(21)}', '${id(10)}'), ('${id(21)}', '${id(12)}');
create table asset_face ("assetId" uuid, "personGroupId" uuid, "ownerId" uuid, "deletedAt" timestamptz, "isVisible" bool);
insert into asset_face values ('${id(10)}', '${id(30)}', '${ME}', null, true), ('${id(10)}', '${id(30)}', '${ME}', null, true), ('${id(13)}', '${id(30)}', '${HER}', null, true);
create table asset_exif ("assetId" uuid, "fileSizeInByte" bigint, latitude float8, longitude float8, city text, state text, country text, description text, make text, model text, "lensModel" text, "fNumber" float8, "exposureTime" text, "focalLength" float8, iso int);
insert into asset_exif values ('${id(10)}', 12345, 48.8566101, 2.3522, 'Paris', null, 'France', '', 'Apple', 'iPhone', null, 1.78, '1/120', null, 50);
create table asset_file ("assetId" uuid, type text, path text, "isEdited" bool);
insert into asset_file values ('${id(10)}', 'thumbnail', '/data/thumbs/${ME}/00/00/${id(10)}_thumbnail.webp', false), ('${id(10)}', 'preview', '/data/thumbs/${ME}/00/00/${id(10)}_preview.jpeg', false),
  ('${id(10)}', 'preview', '/data/thumbs/edited.jpeg', true), ('${id(11)}', 'encoded_video', '/data/encoded-video/live.mp4', false), ('${id(13)}', 'encoded_video', '/data/encoded-video/${HER}/00/00/${id(13)}.mp4', false);`;

const docker = (args: string[], input?: string) => execFileSync('docker', args, { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
const hasPostgres = () => { try { docker(['image', 'inspect', POSTGRES_IMAGE]); return true; } catch { return false; } };

test('the phone list has what a gallery needs, and no secrets or locked photos', { skip: !hasPostgres() && 'needs Docker with Immich\'s Postgres' }, async () => {
  const box = docker(['run', '-d', '--rm', '--network', 'none', '-e', 'POSTGRES_PASSWORD=x', '-e', 'DB_STORAGE_TYPE=HDD', POSTGRES_IMAGE]).trim();
  try {
    for (let i = 0; ; i++) {
      try { docker(['exec', box, 'pg_isready', '-h', '127.0.0.1']); break; }
      catch (e) { if (i > 60) throw e; await new Promise((r) => setTimeout(r, 500)); }
    }
    docker(['exec', '-i', box, 'psql', '-U', 'postgres', '-q', '-v', 'ON_ERROR_STOP=1'], LIBRARY);
    const out = docker(['exec', box, 'psql', '-U', 'postgres', '-q', '-v', 'ON_ERROR_STOP=1', '-c', listSql('list-1', new Date(0))]);
    assert.doesNotMatch(out, /\\N/); // no column can be null
    assert.doesNotMatch(out, /secret|LOCKED|OFFLINE|Gone|Old/i);
    const lines = out.trimEnd().split('\n').map((l) => l.split('\t'));
    assert.deepEqual(lines[0], ['photo-drives-list', String(LIST_FORMAT), 'list-1', '1970-01-01T00:00:00.000Z']);
    assert.deepEqual(lines.at(-1), ['end']);
    const all = (kind: string) => { const names = lines.find((l) => l[0] === '#' + kind)!; return lines.filter((l) => l[0] === kind).map((l) => { assert.equal(l.length, names.length); return Object.fromEntries(names.map((n, i) => [n, l[i]])); }); };
    assert.deepEqual(all('U').map((u) => [u.no, u.name, u.color, u.picture]), [['1', 'Me\\tand tab', '', 'profile/me.png'], ['2', 'Her', 'pink', '']]);
    assert.deepEqual(all('S').map((s) => [s.by, s.with, s.inTimeline]), [['2', '1', '1']]);
    assert.deepEqual(all('L').map((l) => [l.no, l.name, l.about, l.order, l.cover, l.pinned, l.members]), [['1', 'Sea', 'two\\nlines', 'asc', id(10), '1', '1:owner,2:viewer'], ['2', 'Plain', '', 'desc', '', '0', '']]);
    assert.deepEqual(all('P').map((p) => [p.no, p.owner, p.name, p.favorite, p.face, p.born]), [['1', '1', 'Zoé', '1', 'thumbs/face.jpeg', '2000-02-03']]);
    const [a, b, ...rest] = all('A');
    assert.equal(rest.length, 0);
    assert.deepEqual({ ...a, '#A': 0 }, { '#A': 0, id: id(10), owner: '1', video: '0', local: String(Date.UTC(2024, 4, 6, 9, 8, 7) / 1000), taken: String(Date.UTC(2024, 4, 6, 7, 8, 7) / 1000),
      width: '400', height: '300', ms: '0', flags: 'f', name: 'a\\\\b.HEIC', size: '12345', sum: '0102030405060708', color: 'aabbcc', original: 'library/me/a.HEIC',
      thumb: '1', preview: 'thumbs/edited.jpeg', full: '', encoded: '', live: 'library/me/a.MOV', liveEncoded: 'encoded-video/live.mp4',
      lat: '48.85661', lon: '2.35220', city: 'Paris', region: '', country: 'France', about: '', camera: 'Apple iPhone', lens: '', shot: 'f/1.8 1/120s ISO50', albums: '1', people: '1' });
    assert.deepEqual([b.owner, b.video, b.ms, b.flags, b.original, b.thumb, b.encoded, b.albums, b.people], ['2', '1', '61000', 'ats', '', '', '1', '', '']);
  } finally { docker(['rm', '-f', box]); }
});

test('a list that broke off never replaces the one on the drive', { skip: process.platform === 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdl-'));
  const put = (text: string) => execFileSync('sh', ['-ec', LIST_SCRIPT.replace('/data', dir)], { input: text, stdio: ['pipe', 'pipe', 'pipe'] });
  const now = () => fs.readFileSync(path.join(dir, 'photo-drives', 'phone-list.tsv'), 'utf8');
  put('one\nend\n');
  assert.equal(now(), 'one\nend\n');
  assert.throws(() => put('two\nA\t1'));
  assert.throws(() => put(''));
  assert.equal(now(), 'one\nend\n');
  put('three\nend\n');
  assert.equal(now(), 'three\nend\n');
});

test('a phone list that can\'t be written is not an error for the drive', async (t) => {
  const said = t.mock.method(console, 'error', () => undefined);
  const stack = new DriveStack({ id: 'no-such-drive', name: '', fsUuids: [], port: 1, dataSubdir: 'x', createdAt: '' }, '/nonexistent');
  await stack.writePhoneList('1');
  await stack.writePhoneList('1'); // it was not written, so it is tried again
  assert.equal(said.mock.callCount(), 2);
});
