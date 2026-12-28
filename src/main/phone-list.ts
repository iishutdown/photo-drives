// The list for the iPhone app, which reads the drive by itself while this computer may be off. It can't
// use the saved library (a whole database), so a small text file goes next to it, with what a gallery
// needs: profiles, photos, albums, people and places. Made from the database, never read back by this app.
//
// Leave these out, always: passwords, sign-ins, API keys, e-mail addresses, and the locked folder.
import { SAVE_DIR } from './save';

export const LIST_FILE = `${SAVE_DIR}/phone-list.tsv`;
/** Raise it only when an older phone app would misread the list. New columns don't need it: their names are in the list. */
export const LIST_FORMAT = 1;

/** The columns of each kind of line, as [name, SQL]. A line starts with the letter of its kind. */
const KINDS: Record<string, { columns: [string, string][]; from: string }> = {
  // profiles
  U: {
    columns: [['no', 'u.no'], ['id', 'u.id'], ['name', 'u.name'], ['color', `coalesce(u."avatarColor", '')`], ['picture', inData('u."profileImagePath"')]],
    from: 'users u order by u.no',
  },
  // profiles that share all their photos with another one
  S: {
    columns: [['by', 'a.no'], ['with', 'b.no'], ['inTimeline', 'p."inTimeline"::int']],
    from: 'partner p join users a on a.id = p."sharedById" join users b on b.id = p."sharedWithId" order by a.no, b.no',
  },
  // albums; members are "profile:role" and the owner is one of them
  L: {
    columns: [['no', 'l.no'], ['id', 'l.id'], ['name', 'l."albumName"'], ['about', `coalesce(l.description, '')`], ['order', 'l."order"'], ['cover', `coalesce(l."albumThumbnailAssetId"::text, '')`],
      ['pinned', 'l."isPinned"::int'], ['members', `coalesce((select string_agg(u.no || ':' || m.role, ',' order by u.no) from album_user m join users u on u.id = m."userId" where m."albumId" = l.id), '')`]],
    from: 'albums l order by l.no',
  },
  // people, as each profile named them
  P: {
    columns: [['no', 'p.no'], ['id', 'p."personGroupId"'], ['owner', 'u.no'], ['name', 'p.name'], ['hidden', 'p."isHidden"::int'], ['favorite', 'p."isFavorite"::int'],
      ['face', inData('p."thumbnailPath"')], ['born', `coalesce(p."birthDate"::text, '')`]],
    from: 'people p join users u on u.id = p."ownerId" order by p.no',
  },
  // photos and videos, newest first
  A: {
    columns: [
      ['id', 'a.id'], ['owner', 'u.no'], ['video', `(a.type = 'VIDEO')::int`],
      ['local', 'extract(epoch from a."localDateTime")::bigint'], // the clock of where it was taken, as if it was UTC
      ['taken', 'extract(epoch from a."fileCreatedAt")::bigint'],
      ['width', 'coalesce(a.width, 0)'], ['height', 'coalesce(a.height, 0)'], ['ms', 'coalesce(a.duration, 0)'],
      // f favorite, a archived, t in the trash, s under another photo of its stack
      ['flags', `case when a."isFavorite" then 'f' else '' end || case when a.visibility = 'archive' then 'a' else '' end || case when a."deletedAt" is not null then 't' else '' end
        || case when s."primaryAssetId" <> a.id then 's' else '' end`],
      ['name', 'a."originalFileName"'], ['size', 'coalesce(e."fileSizeInByte", 0)'],
      ['sum', `encode(substr(a.checksum, 1, 8), 'hex')`], // the start of its SHA-1, to know an upload again
      ['color', `coalesce(encode(substr(a.thumbhash, 1, 3), 'hex'), '')`], // average colour, see github.com/evanw/thumbhash
      ['original', inData('a."originalPath"')],
      ['thumb', standard('f.thumb', 'thumbs', ['_thumbnail.webp', '-thumbnail.webp'])],
      ['preview', standard('f.preview', 'thumbs', ['_preview.jpeg', '-preview.jpeg'])],
      ['full', inData('f.full_size')],
      ['encoded', standard('f.encoded', 'encoded-video', ['.mp4'])],
      ['live', inData('v."originalPath"')], ['liveEncoded', inData('lf.encoded')],
      ['lat', `coalesce(round(e.latitude::numeric, 5)::text, '')`], ['lon', `coalesce(round(e.longitude::numeric, 5)::text, '')`],
      ['city', `coalesce(e.city, '')`], ['region', `coalesce(e.state, '')`], ['country', `coalesce(e.country, '')`],
      ['about', `coalesce(e.description, '')`], ['camera', `trim(concat_ws(' ', nullif(e.make, ''), nullif(e.model, '')))`], ['lens', `coalesce(e."lensModel", '')`],
      ['shot', `concat_ws(' ', 'f/' || round(e."fNumber"::numeric, 1), e."exposureTime" || 's', round(e."focalLength"::numeric, 1) || 'mm', 'ISO' || e.iso)`],
      ['albums', `coalesce(al.list, '')`], ['people', `coalesce(pe.list, '')`],
    ],
    from: `asset a join users u on u.id = a."ownerId"
      left join asset_exif e on e."assetId" = a.id
      left join files f on f."assetId" = a.id
      left join stack s on s.id = a."stackId"
      left join asset v on v.id = a."livePhotoVideoId" and v.visibility <> 'locked'
      left join files lf on lf."assetId" = v.id
      left join (select t."assetId", string_agg(l.no::text, ',' order by l.no) list from album_asset t join albums l on l.id = t."albumId" group by 1) al on al."assetId" = a.id
      left join (select f."assetId", string_agg(distinct p.no::text, ',') list from asset_face f join people p on p."personGroupId" = f."personGroupId" and p."ownerId" = f."ownerId"
        where f."deletedAt" is null and f."isVisible" group by 1) pe on pe."assetId" = a.id
      where a.visibility in ('timeline', 'archive') and not a."isOffline"
      order by a."localDateTime" desc, a.id`,
  },
};

/** Numbers are shorter than ids, and the same in every line because all of it is read at one moment. */
const WITH = `with users as (select u.*, row_number() over (order by u."createdAt", u.id) no from "user" u where u."deletedAt" is null),
  albums as (select l.*, row_number() over (order by l."createdAt", l.id) no from album l where l."deletedAt" is null),
  people as (select p.*, row_number() over (order by p."ownerId", p."personGroupId") no from person p),
  files as (select "assetId", max(path) filter (where type = 'thumbnail') thumb, max(path) filter (where type = 'preview') preview,
      max(path) filter (where type = 'fullsize') full_size, max(path) filter (where type = 'encoded_video') encoded
    from (select distinct on ("assetId", type) "assetId", type, path from asset_file order by "assetId", type, "isEdited" desc) x group by 1)`;

/** A path inside the drive's Immich data; nothing for a file that is somewhere else. */
function inData(path: string) { return `case when ${path} like '/data/%' then substr(${path}, 7) else '' end`; }

/** Most files have the place Immich always uses: then only the number of the ending is written, starting from 1. */
function standard(path: string, folder: string, endings: string[]) {
  const usual = `'/data/${folder}/' || a."ownerId" || '/' || substr(a.id::text, 1, 2) || '/' || substr(a.id::text, 3, 2) || '/' || a.id`;
  return `case ${endings.map((e, i) => `when ${path} = ${usual} || '${e}' then '${i + 1}'`).join(' ')} else ${inData(path)} end`;
}

/** Makes the list on psql's output: tabs between columns, and \\ \t \n \r written as in Postgres' COPY. */
export function listSql(listId: string, at = new Date()): string {
  if (!/^[\w-]+$/.test(listId)) throw new Error('not an id');
  const copy = (select: string) => `copy (${select}) to stdout;`;
  return ['begin isolation level repeatable read read only;',
    // a library that was just loaded from the drive has no statistics yet: Postgres would then go
    // through all photos once for each photo, which takes many minutes instead of a second
    'set local enable_nestloop = off; set local statement_timeout = \'120s\';',
    copy(`select 'photo-drives-list', ${LIST_FORMAT}, '${listId}', '${at.toISOString()}'`),
    ...Object.entries(KINDS).flatMap(([kind, k]) => [
      copy(`select '#${kind}', ${k.columns.map(([name]) => `'${name}'`).join(', ')}`),
      copy(`${WITH} select '${kind}', ${k.columns.map(([, sql]) => sql).join(', ')} from ${k.from}`),
    ]),
    copy(`select 'end'`), 'commit;'].join('\n');
}

/** Shell script that puts its input on the drive: a phone reading the list sees the old one or the new one, never half. */
export const LIST_SCRIPT = `cd /data; mkdir -p ${SAVE_DIR}; cat > ${LIST_FILE}.part
[ "$(tail -n 1 ${LIST_FILE}.part)" = end ]
sync -f ${LIST_FILE}.part
for i in 1 2 3 4 5; do if mv -f ${LIST_FILE}.part ${LIST_FILE}; then exit 0; fi; sleep 1; done; exit 1`;
