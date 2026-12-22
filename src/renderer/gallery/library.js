/* global pd */
'use strict';
// What the open profile holds, as the gallery sees it: photos, the sections of a timeline, and how to ask Immich for them.
const lib = {
  url: '',
  api: (method, where, body) => pd.call('gallery:api', method, where, body),
  get: (where, query) => {
    const q = new URLSearchParams(Object.entries(query || {}).filter(([, v]) => v !== undefined && v !== null)).toString();
    return lib.api('GET', where + (q ? `?${q}` : ''));
  },
  thumb: (id) => `${lib.url}/api/assets/${id}/thumbnail?size=thumbnail`,
  preview: (id) => `${lib.url}/api/assets/${id}/thumbnail?size=preview`,
  full: (id) => `${lib.url}/api/assets/${id}/thumbnail?size=fullsize`,
  original: (id) => `${lib.url}/api/assets/${id}/original`,
  video: (id) => `${lib.url}/api/assets/${id}/video/playback`,
  face: (p) => `${lib.url}/api/people/${p.id}/thumbnail?updatedAt=${encodeURIComponent(p.updatedAt || '')}`,
};

// ---------- dates ----------
// Immich gives local times as if they were UTC, so they are also shown as UTC: the clock of where the photo was taken.
const inUtc = (o) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...o });
const DATE = {
  month: inUtc({ month: 'long', year: 'numeric' }), monthOnly: inUtc({ month: 'long' }), monthShort: inUtc({ month: 'short', year: 'numeric' }),
  day: inUtc({ weekday: 'short', day: 'numeric', month: 'long' }), dayYear: inUtc({ day: 'numeric', month: 'long', year: 'numeric' }),
  full: inUtc({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }), time: inUtc({ hour: '2-digit', minute: '2-digit' }),
};
const plural = (n, one, many = one + 's') => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
/** 75000 (milliseconds) becomes 1:15 */
function clock(ms) {
  const s = Math.round((ms || 0) / 1000), two = (n) => String(n).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
}

// ---------- photos ----------
/** One month of the timeline arrives as columns; the gallery works with one object per photo. */
function fromBucket(b) {
  return b.id.map((id, i) => ({
    id, ratio: b.ratio[i] || 1, video: !b.isImage[i], favorite: b.isFavorite[i], hash: b.thumbhash[i], duration: b.duration[i],
    live: b.livePhotoVideoId[i], city: b.city[i], country: b.country[i], stack: b.stack && b.stack[i] ? { id: b.stack[i][0], count: Number(b.stack[i][1]) } : null,
    time: Date.parse(b.fileCreatedAt[i]) + (b.localOffsetHours[i] || 0) * 3600000, trashed: b.isTrashed[i], visibility: b.visibility[i],
  }));
}
/** The same object, from a search result or a memory. */
function fromAsset(a) {
  return {
    id: a.id, ratio: a.width && a.height ? a.width / a.height : 1, video: a.type === 'VIDEO', favorite: a.isFavorite, hash: a.thumbhash, duration: a.duration,
    live: a.livePhotoVideoId, city: a.exifInfo?.city, country: a.exifInfo?.country, stack: a.stack ? { id: a.stack.id, count: a.stack.assetCount } : null,
    time: Date.parse(a.localDateTime), trashed: a.isTrashed, visibility: a.visibility, name: a.originalFileName,
  };
}
const describe = (a) => [a.video ? 'Video' : 'Photo', DATE.dayYear.format(a.time), a.city].filter(Boolean).join(', ');

/**
 * A list of photos in sections (months), each loaded when it is needed.
 * `query` is what Immich's timeline takes: albumId, personId, isFavorite, isTrashed, visibility, order.
 */
class Timeline {
  constructor(query, { only } = {}) { this.query = query; this.only = only; this.sections = []; this.months = true; }
  async open() {
    const list = await lib.get('/timeline/buckets', this.query);
    this.sections = list.map((b) => ({ key: b.timeBucket, time: Date.parse(b.timeBucket), count: b.count, assets: null }));
    if (this.only) { await this.loadAll(); this.sections = this.sections.filter((s) => s.assets.length); }
    return this;
  }
  load(section) {
    if (section.assets) return Promise.resolve(section);
    section.loading ||= lib.get('/timeline/bucket', { ...this.query, timeBucket: section.key }).then((b) => {
      const assets = fromBucket(b);
      section.assets = this.only ? assets.filter(this.only) : assets;
      section.count = section.assets.length;
      return section;
    }).finally(() => { section.loading = null; });
    return section.loading;
  }
  /** Loads everything, a few months at a time. `each` is told about every month, and stops it by returning false. */
  async loadAll(each) {
    const todo = this.sections.filter((s) => !s.assets);
    const worker = async () => { for (let s; (s = todo.shift());) { await this.load(s); if (each && each(s) === false) todo.length = 0; } };
    await Promise.all([1, 2, 3, 4].map(worker));
  }
  get count() { return this.sections.reduce((n, s) => n + s.count, 0); }
  remove(ids) {
    for (const s of this.sections) if (s.assets && s.assets.some((a) => ids.has(a.id))) { s.assets = s.assets.filter((a) => !ids.has(a.id)); s.count = s.assets.length; }
    this.sections = this.sections.filter((s) => s.count);
  }
  /** Asks what is there now, and keeps what did not change. */
  async refresh() {
    const old = new Map(this.sections.map((s) => [s.key, s]));
    const fresh = await new Timeline(this.query).open();
    let changed = fresh.sections.length !== this.sections.length;
    if (this.only) return false;
    this.sections = fresh.sections.map((s) => { const o = old.get(s.key); if (o && o.count === s.count) return o; changed = true; return s; });
    return changed;
  }
}

/** Photos in one go and in the order they come, page by page: search results. */
class Results {
  constructor(page) { this.page = page; this.sections = [{ key: 'all', time: 0, count: 0, assets: [] }]; this.months = false; this.next = 1; }
  async open() { await this.more(); return this; }
  async more() {
    if (!this.next || this.busy) return false;
    this.busy = true;
    try {
      const r = await this.page(this.next);
      const s = this.sections[0], have = new Set(s.assets.map((a) => a.id));
      s.assets = s.assets.concat(r.items.filter((a) => !have.has(a.id)).map(fromAsset)); s.count = s.assets.length;
      this.next = r.nextPage ? Number(r.nextPage) : null;
      return true;
    } finally { this.busy = false; }
  }
  load(s) { return Promise.resolve(s); }
  async loadAll() { /* pages come while scrolling */ }
  get count() { return this.sections[0].count; }
  remove(ids) { const s = this.sections[0]; s.assets = s.assets.filter((a) => !ids.has(a.id)); s.count = s.assets.length; }
  async refresh() { return false; }
}

// ---------- the blurred picture shown until the photo is there ----------
// Decoder of ThumbHash (https://github.com/evanw/thumbhash, MIT, Evan Wallace), drawn small: it is stretched anyway.
const blurCanvas = document.createElement('canvas');
function blur(a) {
  if (a.blur !== undefined || !a.hash) return a.blur || '';
  const hash = Uint8Array.from(atob(a.hash), (c) => c.charCodeAt(0));
  const h24 = hash[0] | (hash[1] << 8) | (hash[2] << 16), h16 = hash[3] | (hash[4] << 8);
  const lDc = (h24 & 63) / 63, pDc = ((h24 >> 6) & 63) / 31.5 - 1, qDc = ((h24 >> 12) & 63) / 31.5 - 1, lScale = ((h24 >> 18) & 31) / 31;
  const alpha = h24 >> 23, pScale = ((h16 >> 3) & 63) / 63, qScale = ((h16 >> 9) & 63) / 63, wide = h16 >> 15;
  const lx = Math.max(3, wide ? (alpha ? 5 : 7) : h16 & 7), ly = Math.max(3, wide ? h16 & 7 : (alpha ? 5 : 7));
  let at = 0; const start = alpha ? 6 : 5;
  const channel = (nx, ny, scale) => {
    const ac = [];
    for (let cy = 0; cy < ny; cy++) for (let cx = cy ? 0 : 1; cx * ny < nx * (ny - cy); cx++) { ac.push((((hash[start + (at >> 1)] >> ((at & 1) << 2)) & 15) / 7.5 - 1) * scale); at++; }
    return ac;
  };
  const lAc = channel(lx, ly, lScale), pAc = channel(3, 3, pScale * 1.25), qAc = channel(3, 3, qScale * 1.25);
  const w = lx >= ly ? 16 : Math.round(16 * lx / ly), h = lx >= ly ? Math.round(16 * ly / lx) : 16;
  const img = new ImageData(w, h), fx = [], fy = [];
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i += 4) {
    let l = lDc, p = pDc, q = qDc;
    for (let c = 0; c < Math.max(lx, 3); c++) fx[c] = Math.cos(Math.PI / w * (x + .5) * c);
    for (let c = 0; c < Math.max(ly, 3); c++) fy[c] = Math.cos(Math.PI / h * (y + .5) * c);
    for (let cy = 0, j = 0; cy < ly; cy++) for (let cx = cy ? 0 : 1; cx * ly < lx * (ly - cy); cx++, j++) l += lAc[j] * fx[cx] * fy[cy] * 2;
    for (let cy = 0, j = 0; cy < 3; cy++) for (let cx = cy ? 0 : 1; cx < 3 - cy; cx++, j++) { const f = fx[cx] * fy[cy] * 2; p += pAc[j] * f; q += qAc[j] * f; }
    const b = l - 2 / 3 * p, r = (3 * l - b + q) / 2;
    img.data[i] = 255 * r; img.data[i + 1] = 255 * (r - q); img.data[i + 2] = 255 * b; img.data[i + 3] = 255;
  }
  blurCanvas.width = w; blurCanvas.height = h;
  blurCanvas.getContext('2d', { willReadFrequently: true }).putImageData(img, 0, 0);
  return (a.blur = `url(${blurCanvas.toDataURL()})`);
}
