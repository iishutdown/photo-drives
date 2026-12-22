/* global pd, h, icon, lib, state, app, modal, toast, topBar, tool, avatarEl, phoneLabel, connectPhone, phoneUploads, updateUploadsButton, withBusy, Timeline, Results, Grid, Viewer, viewer, fromAsset, actions, say, menuAt, closeMenu, confirmSheet, sortAlbums, coverOf, DATE, plural, leaveViewer */
'use strict';
// The open profile: sidebar, pages, and the way between them. Immich keeps doing the work behind it.
// A page is { page: 'photos' | 'album' | …, …what it needs }; going back returns to the one it was opened from.
const gal = { open: false, page: null, grid: null, albums: [], rowHeight: Number(localStorage.getItem('gallery-size')) || 190, scroll: new Map() };
const SIZES = [90, 120, 150, 190, 240, 300, 380];

const PLACES = [
  [null, [['photos', 'Photos', 'photo'], ['favorites', 'Favorites', 'heart'], ['videos', 'Videos', 'video'], ['map', 'Map', 'map', '/map']]],
  ['Collections', [['people', 'People', 'person'], ['albums', 'Albums', 'album']]],
  ['More', [['archive', 'Archive', 'archive'], ['locked', 'Locked Folder', 'lock', '/locked'], ['sharing', 'Sharing', 'share', '/sharing'], ['utilities', 'Utilities', 'tools', '/utilities'], ['trash', 'Trash', 'trash']]],
];
const LISTS = { // pages that are one list of photos
  photos: { title: 'Photos', query: { visibility: 'timeline', withStacked: true }, empty: ['No Photos Yet', 'Drop photos and videos here, or choose Add. They are copied to the drive.'] },
  favorites: { title: 'Favorites', query: { isFavorite: true, withStacked: true }, empty: ['No Favorites', 'Click the heart on a photo to find it here.'] },
  videos: { title: 'Videos', query: { visibility: 'timeline' }, only: (a) => a.video, empty: ['No Videos', 'Videos on this drive show up here.'] },
  archive: { title: 'Archive', query: { visibility: 'archive', withStacked: true }, empty: ['The Archive Is Empty', 'Archived photos leave your main view, but stay in their albums.'] },
  trash: { title: 'Trash', query: { isTrashed: true }, empty: ['The Trash Is Empty', 'Deleted photos wait here before Immich erases them.'] },
};
const personName = (p) => p.name || 'Add a Name';

// ---------- what is selected ----------
const selection = {
  map: new Map(), last: null,
  get size() { return this.map.size; }, has(id) { return this.map.has(id); }, get list() { return [...this.map.values()]; },
  set(assets, on) { for (const a of assets) if (on) this.map.set(a.id, a); else this.map.delete(a.id); this.last = on ? assets[assets.length - 1] : null; this.changed(); },
  range(grid, to) {
    const all = grid.sections.flatMap((s) => s.assets || []), i = all.findIndex((a) => a.id === this.last.id), j = all.indexOf(to);
    if (i < 0 || j < 0) return this.set([to], true);
    this.set(all.slice(Math.min(i, j), Math.max(i, j) + 1), true); this.last = to;
  },
  clear() { if (this.map.size) { this.map.clear(); this.last = null; this.changed(); } },
  changed() { gal.grid?.repaint(); drawSelectionBar(); },
};
function drawSelectionBar() {
  const bar = gal.bar; if (!bar) return;
  bar.classList.toggle('hidden', !selection.size); if (!selection.size) return;
  const list = selection.list, trash = gal.page.page === 'trash';
  const b = (sym, label, fn, cls = '') => h('button', { class: `round flat ${cls}`, title: label, 'aria-label': label, onclick: fn }, icon(sym));
  bar.replaceChildren(b('close', 'Clear Selection', () => selection.clear()), h('span', { class: 'howmany', role: 'status' }, `${selection.size.toLocaleString('en')} selected`),
    ...(trash ? [h('button', { class: 'flat', onclick: () => actions.restore(list) }, icon('again'), 'Restore'), b('trash', 'Delete for Good', () => actions.forever(list), 'danger')]
      : [b(list.every((a) => a.favorite) ? 'heartFull' : 'heart', 'Favorite', () => actions.favorite(list)), b('albumAdd', 'Add to Album', () => actions.addToAlbum(list)),
        b('tray', 'Save Originals', () => actions.save(list)), b('trash', 'Delete', () => actions.trash(list), 'danger'), b('more', 'More', (e) => menuAt(e, actions.menu(list).filter((x) => !x || x[0] !== 'check')))]));
}

// ---------- opening and leaving ----------
/** Shows a profile's photos. Called once its sign-in worked. */
function openGallery(profile, url) {
  Object.assign(gal, { open: true, page: null, albums: [], who: profile }); gal.scroll.clear(); lib.url = url; selection.map.clear();
  gal.bar = h('div', { class: 'selbar glass hidden', role: 'toolbar', 'aria-label': 'Selected photos' });
  gal.main = h('main', { class: 'gmain' });
  gal.side = h('nav', { class: 'side', 'aria-label': 'Library' });
  gal.tools = h('div', { class: 'gtools' });
  gal.search = h('input', { type: 'search', placeholder: 'Search your photos', 'aria-label': 'Search', autocomplete: 'off' });
  const box = h('div', { class: 'gsearch' }, icon('search'), gal.search, gal.hints = h('div', { class: 'hints hidden' }));
  gal.search.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && gal.search.value.trim()) { hideHints(); go({ page: 'search', q: gal.search.value.trim(), kind: gal.page?.kind || 'smart', only: '' }); gal.search.blur(); }
    if (e.key === 'Escape') { hideHints(); gal.search.blur(); }
  });
  gal.search.addEventListener('input', hint); gal.search.addEventListener('focus', hint); gal.search.addEventListener('blur', () => setTimeout(hideHints, 150));
  const bar = topBar('Profiles', goBack, tool('sidebar', 'Show or Hide the Sidebar', toggleSide, 'round flat sidebtn'), h('div', { class: 'title who-now' }, avatarEl(profile, 'mini'), h('span', {}, profile.name)),
    h('div', { class: 'spacer' }), box, h('div', { class: 'spacer' }), gal.tools,
    h('button', { id: 'vb-uploads', class: 'glass hidden', onclick: phoneUploads }, icon('tray'), h('span', { class: 'wide' }, 'Phone Uploads')),
    h('button', { id: 'vb-phone', class: `glass phone-btn${window.phoneSharingOn ? ' on' : ''}`, title: 'Connect Your Phone', onclick: () => connectPhone(state.current) }, ...phoneLabel()),
    h('button', { class: 'glass', title: 'Add photos and videos from this computer', onclick: addPhotos }, icon('plus'), 'Add'));
  gal.back = bar.querySelector('.back');
  gal.el = h('div', { class: 'gallery' }, bar, h('div', { class: 'gbody' }, gal.side, gal.main), gal.bar, gal.drop = h('div', { class: 'dropzone hidden' }, h('div', { class: 'glass' }, icon('upload'), h('span', {}, 'Drop to add to this profile'))));
  gal.el.classList.toggle('noside', localStorage.getItem('gallery-side') === '0');
  app.replaceChildren(gal.el);
  updateUploadsButton(); drawSide(); go({ page: 'photos' });
  gal.albumsChanged();
  clearInterval(gal.timer); gal.timer = setInterval(() => { if (document.hasFocus() && !viewer && !selection.size) lookForNew(); }, 60000);
}
function closeGallery() {
  gal.open = false; clearInterval(gal.timer); viewer?.close(true); closeMenu(); selection.map.clear(); gal.grid?.destroy(); gal.grid = null; gal.bar = null;
  document.documentElement.classList.remove('immich-page');
}
/** The one back button: from a photo to its list, from there to where it was opened, and in the end to the profiles. */
function goBack() {
  const up = gal.page?.back;
  if (up) return go(up, true);
  leaveViewer();
}
const sideWidth = () => (gal.el.classList.contains('noside') ? 0 : gal.side.offsetWidth);
function toggleSide() {
  const off = gal.el.classList.toggle('noside'); localStorage.setItem('gallery-side', off ? '0' : '1');
  if (gal.page?.page === 'immich') pd.call('view:inset', sideWidth());
}
gal.albumsChanged = async () => { try { gal.albums = sortAlbums(await lib.get('/albums')); } catch { /* the sidebar just stays without albums */ } if (gal.open) drawSide(); };

function drawSide() {
  const at = gal.page?.at && gal.page.page === 'immich' ? gal.page.place : gal.page?.page;
  const row = (on, sym, label, to) => h('button', { class: 'srow' + (on ? ' on' : ''), 'aria-current': on ? 'page' : null, onclick: () => go(to) }, sym, h('span', {}, label));
  gal.side.replaceChildren(h('div', { class: 'sidebox' }, PLACES.map(([title, rows]) => [title ? h('div', { class: 'shead' }, title) : null, rows.map(([id, label, sym, url]) => [
    row(at === id, icon(sym), label, url ? { page: 'immich', at: url, title: label, place: id } : { page: id }),
    id === 'albums' ? gal.albums.slice(0, 6).map((al) => row(gal.page?.page === 'album' && gal.page.id === al.id, coverOf(al), al.albumName || 'Untitled', { page: 'album', id: al.id })) : null]).flat(2)]).flat(3),
  h('div', { class: 'spacer' }), row(at === 'classic', icon('file'), 'Classic Immich', { page: 'immich', at: '/photos', place: 'classic', title: 'Immich', whole: true, from: true })));
}

// ---------- pages ----------
let turn = 0;
/** Goes to a page. `returning` keeps where the user was in it. */
async function go(page, returning) {
  if (!gal.open) return;
  const from = gal.page, mine = ++turn, still = () => mine === turn && gal.open;
  if (from && gal.grid) gal.scroll.set(pageKey(from), gal.grid.anchor());
  if (!returning && from && (['album', 'person', 'search', 'memory'].includes(page.page) || page.from) && pageKey(from) !== pageKey(page)) page.back = from.page === page.page ? from.back : from;
  gal.page = page; gal.grid?.destroy(); gal.grid = null; gal.counted = null; gal.noteIfEmpty = null; selection.clear(); closeMenu(); gal.tools.replaceChildren();
  gal.back.title = page.back ? 'Back' : 'Profiles'; gal.back.setAttribute('aria-label', page.back ? 'Back' : 'Back to profiles');
  if (page.page !== 'search') gal.search.value = '';
  if (from?.page === 'immich' || page.page === 'immich') pd.call('view:close');
  drawSide();
  gal.main.replaceChildren(h('div', { class: 'gwait' }, h('span', { class: 'spinner big' })));
  try { await (LISTS[page.page] ? listPage : PAGES[page.page])(page, still, returning); }
  catch (e) { if (still()) gal.main.replaceChildren(emptyNote('That Didn’t Work', e.message, h('button', { class: 'primary', onclick: () => go(page, true) }, 'Try Again'))); }
}
const pageKey = (p) => [p.page, p.id, p.q, p.at].filter(Boolean).join('/');
gal.reload = async (all) => {
  const g = gal.grid; if (!g) return;
  if (g.source.months) { const s = await actions.run(() => new Timeline(g.source.query, { only: g.source.only }).open()); if (!s || gal.grid !== g) return; if (!all) { const old = new Map(g.sections.map((x) => [x.key, x])); s.sections = s.sections.map((x) => { const o = old.get(x.key); return o && o.assets && o.count === x.count ? o : x; }); } g.source.sections = s.sections; g.relayout(); gal.counted?.(); gal.noteIfEmpty(); fillIn(g); }
};
/** Photos that a phone or another computer added while the page is open. */
async function lookForNew() { const g = gal.grid; if (g && g.source.months && await g.source.refresh().catch(() => false) && gal.grid === g) { g.relayout(); gal.counted?.(); fillIn(g); } }

const emptyNote = (title, text, ...more) => h('div', { class: 'empty enter' }, h('h1', {}, title), h('p', {}, text), ...more);
const heading = (title, sub, ...more) => h('div', { class: 'ghead' }, h('div', { class: 'gheadtext' }, h('h1', {}, title), sub), ...more);

/** Loads the months nobody looked at yet, quietly, so that scrolling anywhere finds the layout ready. */
function fillIn(grid) { grid.source.loadAll((s) => { if (gal.grid !== grid) return false; grid.changed(s); return true; }).catch(() => undefined); }

function showGrid(source, head, page, returning, empty) {
  const grid = gal.grid = new Grid(source, { selection, rowHeight: gal.rowHeight, head, on: {
    open: (a, tile) => { viewer = new Viewer(grid, a, tile); },
    menu: (a, e) => menuAt(e, actions.menu(selection.has(a.id) ? selection.list : [a])),
    zoom: (n) => resize(n),
  } });
  gal.main.replaceChildren(grid.el);
  let note = null;
  gal.noteIfEmpty = () => { if (!source.count && !note) grid.top.append(note = emptyNote(...empty)); else if (source.count && note) { note.remove(); note = null; } };
  gal.noteIfEmpty();
  grid.resize();
  const was = returning && gal.scroll.get(pageKey(page));
  if (was) { const s = source.sections; (async () => { for (const x of s) { if (gal.grid !== grid) return; await source.load(x); if (x.assets.some((a) => a.id === was.id)) break; } if (gal.grid === grid) { grid.measure(); grid.reveal(was.id, was.at); fillIn(grid); } })().catch(() => undefined); }
  else fillIn(grid);
  return grid;
}
function resize(n) {
  const i = Math.min(SIZES.length - 1, Math.max(0, SIZES.indexOf(gal.rowHeight) + n)); if (SIZES[i] === gal.rowHeight || !gal.grid) return;
  gal.rowHeight = SIZES[i]; localStorage.setItem('gallery-size', gal.rowHeight); gal.grid.rowHeight = gal.rowHeight; gal.grid.relayout();
}
const sizeButtons = () => h('div', { class: 'sizes glass' }, h('button', { class: 'round flat', title: 'Smaller Photos', 'aria-label': 'Smaller photos', onclick: () => resize(-1) }, icon('minus')), h('button', { class: 'round flat', title: 'Larger Photos', 'aria-label': 'Larger photos', onclick: () => resize(1) }, icon('plus')));

async function listPage(page, still, returning) {
  const def = LISTS[page.page], source = await new Timeline(def.query, { only: def.only }).open();
  if (!still()) return;
  const sub = h('p', { class: 'sub' }), head = h('div', {});
  gal.counted = () => { sub.textContent = plural(source.count, 'item'); };
  gal.counted();
  if (page.page === 'photos') { gal.tools.append(viewSwitch(page)); if (page.view && page.view !== 'all') return overview(source, page, still); }
  head.append(heading(def.title, sub, ...(page.page === 'trash' && source.count ? [h('button', { onclick: actions.restoreAll }, 'Restore All'), h('button', { class: 'danger', onclick: actions.emptyTrash }, 'Empty Trash')] : [])));
  if (page.page === 'photos') addMemories(head, still);
  gal.tools.append(sizeButtons());
  const grid = showGrid(source, head, page, returning, def.empty);
  if (page.month) grid.goTo(page.month);
}
const viewSwitch = (page) => h('div', { class: 'switcher', role: 'group', 'aria-label': 'View' }, [['years', 'Years'], ['months', 'Months'], ['all', 'All']].map(([id, label]) => h('button', { class: (page.view || 'all') === id ? 'on' : '', 'aria-pressed': String((page.view || 'all') === id), onclick: () => go({ page: 'photos', view: id }) }, label)));

/** Years or months as large pictures. A picture is chosen when its card comes near the screen. */
function overview(source, page, still) {
  const byYear = new Map();
  for (const s of source.sections) { const y = new Date(s.time).getUTCFullYear(); if (!byYear.has(y)) byYear.set(y, []); byYear.get(y).push(s); }
  const look = new IntersectionObserver((seen) => { for (const e of seen) if (e.isIntersecting) { look.unobserve(e.target); e.target.fill(); } }, { rootMargin: '500px' });
  const card = (title, sub, section, onclick) => {
    const pic = h('span', { class: 'opic' }), el = h('button', { class: 'ocard', onclick }, pic, h('span', { class: 'otext' }, h('strong', {}, title), h('span', {}, sub)));
    el.fill = async () => { const s = await source.load(section).catch(() => null); if (!s || !still()) return; const wide = s.assets.filter((a) => !a.video && a.ratio > 1.1), a = wide.find((x) => x.favorite) || wide[Math.floor(wide.length / 3)] || s.assets[0]; if (!a) return; pic.style.backgroundImage = blur(a); const i = h('img', { alt: '' }); i.onload = () => i.classList.add('in'); i.src = lib.preview(a.id); pic.append(i); };
    look.observe(el); return el;
  };
  const items = (list) => plural(list.reduce((n, s) => n + s.count, 0), 'item');
  const wrap = h('div', { class: 'scroller plain' }, page.view === 'years'
    ? [heading('Years'), h('div', { class: 'years' }, [...byYear].map(([y, list]) => card(String(y), items(list), list.reduce((b, s) => (s.count > b.count ? s : b)), () => go({ page: 'photos', view: 'months', year: y }))))]
    : [heading('Months'), [...byYear].map(([y, list]) => h('section', { 'data-year': y }, h('h2', { class: 'oyear' }, String(y)), h('div', { class: 'months' }, list.map((s) => card(DATE.monthOnly.format(s.time), items([s]), s, () => go({ page: 'photos', month: s.key }))))))]);
  gal.main.replaceChildren(wrap);
  if (page.year) wrap.querySelector(`[data-year="${page.year}"]`)?.scrollIntoView();
}

async function addMemories(head, still) {
  const list = await lib.get('/memories', { for: new Intl.DateTimeFormat('en-CA').format(new Date()) }).catch(() => []);
  const now = new Date().getFullYear(), good = list.filter((m) => m.assets.length);
  if (!still() || !good.length) return;
  head.append(h('div', { class: 'memories' }, good.map((m) => {
    const n = m.data?.year ? now - m.data.year : 0, title = n ? (n === 1 ? 'One Year Ago' : `${n} Years Ago`) : 'A Memory', a = fromAsset(m.assets[0]);
    return h('button', { class: 'memory', style: `background-image:${blur(a)}`, onclick: () => go({ page: 'memory', id: m.id, title, memory: m }) }, h('img', { src: lib.preview(a.id), alt: '' }), h('strong', {}, title));
  })));
}

const PAGES = {
  async memory(page) {
    const source = new Results(async () => ({ items: page.memory.assets, nextPage: null })); await source.open();
    gal.tools.append(sizeButtons());
    showGrid(source, heading(page.title, h('p', { class: 'sub' }, DATE.full.format(source.sections[0].assets[0].time))), page, false, ['Nothing Here', '']);
  },

  async albums(page, still) {
    await gal.albumsChanged(); if (!still()) return;
    const make = () => nameSheet('New Album', '', 'Create', async (name) => { const al = await lib.api('POST', '/albums', { albumName: name }); gal.albumsChanged(); go({ page: 'album', id: al.id }); });
    const card = (al) => h('button', { class: 'acard', onclick: () => go({ page: 'album', id: al.id }), oncontextmenu: (e) => { e.preventDefault(); menuAt(e, albumMenu(al)); } }, coverOf(al), h('strong', {}, al.albumName || 'Untitled'), h('span', { class: 'sub' }, plural(al.assetCount, 'item') + (al.shared ? ' · Shared' : '')));
    gal.main.replaceChildren(h('div', { class: 'scroller plain' }, heading('Albums', h('p', { class: 'sub' }, plural(gal.albums.length, 'album')), h('button', { class: 'primary', onclick: make }, icon('plus'), 'New Album')),
      gal.albums.length ? h('div', { class: 'acards' }, gal.albums.map(card)) : emptyNote('No Albums Yet', 'Make one here, or select photos and choose Add to Album.')));
  },
  async album(page, still, returning) {
    const al = await lib.get(`/albums/${page.id}`), source = await new Timeline({ albumId: page.id, order: al.order }).open(); if (!still()) return;
    const sub = h('p', { class: 'sub' }), span = al.startDate ? [...new Set([al.startDate, al.endDate].sort().map((d) => DATE.monthShort.format(Date.parse(d))))].join(' – ') : '';
    gal.counted = () => { sub.textContent = [plural(source.count, 'item'), span].filter(Boolean).join(' · '); }; gal.counted();
    gal.tools.append(sizeButtons());
    showGrid(source, heading(al.albumName || 'Untitled', h('div', {}, sub, al.description ? h('p', { class: 'about' }, al.description) : null), tool('share', 'Share This Album', () => go({ page: 'immich', at: `/albums/${al.id}`, title: 'Share', from: true })), tool('more', 'More', (e) => menuAt(e, albumMenu(al)))), page, returning,
      ['This Album Is Empty', 'Select photos anywhere and choose Add to Album.']);
  },

  async people(page, still) {
    const people = []; let more = true;
    for (let n = 1; more; n++) { const r = await lib.get('/people', { page: n, size: 500, withHidden: !!page.hidden }); people.push(...r.people); more = r.hasNextPage; if (!still()) return; }
    const face = (p) => h('button', { class: `pcard${p.isHidden ? ' off' : ''}`, onclick: () => go({ page: 'person', id: p.id }), oncontextmenu: (e) => { e.preventDefault(); menuAt(e, personMenu(p, () => go(page, true))); } },
      h('span', { class: 'pface' }, h('img', { src: lib.face(p), alt: '', loading: 'lazy' }), p.isFavorite ? icon('heartFull') : null), h('span', { class: p.name ? 'pname' : 'pname none' }, personName(p)));
    const named = people.filter((p) => p.name), rest = people.filter((p) => !p.name);
    gal.main.replaceChildren(h('div', { class: 'scroller plain' }, heading('People', h('p', { class: 'sub' }, `${plural(named.length, 'person', 'people')} with a name`), h('button', { onclick: () => go({ page: 'people', hidden: !page.hidden }) }, page.hidden ? 'Hide Hidden People' : 'Show Hidden People')),
      people.length ? null : emptyNote('No People Yet', 'Immich looks for faces after photos are added. They show up here by themselves.'),
      named.length ? h('div', { class: 'pcards' }, named.map(face)) : null, rest.length ? [h('h2', { class: 'oyear' }, 'Who Is This?'), h('div', { class: 'pcards small' }, rest.map(face))] : null));
  },
  async person(page, still, returning) {
    const p = await lib.get(`/people/${page.id}`), source = await new Timeline({ personId: page.id, visibility: 'timeline' }).open(); if (!still()) return;
    const sub = h('p', { class: 'sub' }); gal.counted = () => { sub.textContent = plural(source.count, 'item'); }; gal.counted();
    gal.tools.append(sizeButtons());
    showGrid(source, h('div', { class: 'phead' }, h('img', { class: 'pbig', src: lib.face(p), alt: '' }), heading(p.name || 'Who Is This?', sub, p.name ? null : h('button', { class: 'primary', onclick: () => renamePerson(p) }, 'Add a Name'), tool('more', 'More', (e) => menuAt(e, personMenu(p, (gone) => (gone ? go({ page: 'people' }) : go({ ...page }, true))))))), page, returning, ['No Photos', 'No photos of this person are in your library now.']);
  },

  async search(page, still) {
    gal.search.value = page.q;
    const only = { photos: { type: 'IMAGE' }, videos: { type: 'VIDEO' }, favorites: { isFavorite: true } }[page.only] || {};
    const ask = (n) => (page.kind === 'smart' ? lib.api('POST', '/search/smart', { query: page.q, page: n, size: 100, withExif: true, ...only })
      : lib.api('POST', '/search/metadata', { [page.kind === 'text' ? 'ocr' : page.kind === 'about' ? 'description' : 'originalFileName']: page.q, page: n, size: 200, withExif: true, ...only }));
    const source = await new Results(async (n) => (await ask(n)).assets).open().catch((e) => { throw page.kind === 'smart' ? new Error('Immich can’t search by what is in a photo right now. It may still be starting. Searching by file name works.') : e; }); if (!still()) return;
    const words = page.q.toLowerCase(), albums = gal.albums.filter((a) => a.albumName.toLowerCase().includes(words)), people = await lib.get('/search/person', { name: page.q }).catch(() => []); if (!still()) return;
    const chips = (list, now, set) => h('div', { class: 'switcher' }, list.map(([id, label]) => h('button', { class: id === now ? 'on' : '', 'aria-pressed': String(id === now), onclick: () => go({ ...page, ...set(id) }) }, label)));
    const head = h('div', {}, heading(`“${page.q}”`), h('div', { class: 'filters' },
      chips([['smart', 'What’s in It'], ['name', 'File Name'], ['about', 'Description'], ['text', 'Text in It']], page.kind, (kind) => ({ kind })), chips([['', 'All'], ['photos', 'Photos'], ['videos', 'Videos'], ['favorites', 'Favorites']], page.only, (o) => ({ only: o })),
      h('button', { class: 'ghost', onclick: () => go({ page: 'immich', at: `/search?query=${encodeURIComponent(JSON.stringify({ query: page.q }))}`, title: 'Search', from: true }) }, 'More Filters…')),
    people.length || albums.length ? h('div', { class: 'found' }, people.slice(0, 8).map((p) => h('button', { onclick: () => go({ page: 'person', id: p.id }) }, h('img', { src: lib.face(p), alt: '' }), personName(p))), albums.slice(0, 8).map((al) => h('button', { onclick: () => go({ page: 'album', id: al.id }) }, coverOf(al), al.albumName))) : null);
    gal.tools.append(sizeButtons());
    showGrid(source, head, page, false, ['Nothing Found', page.kind === 'smart' ? 'Try other words, or look for a file name.' : 'Try “What’s in It”.']);
  },

  /** A page of Immich itself, shown inside the app; `whole` brings Immich's own menus too. */
  async immich(page, still) {
    try { await pd.call('view:open', page.at, page.whole ? -1 : sideWidth()); }
    catch (e) { if (still()) throw e; return; }
    if (still()) gal.main.replaceChildren();
  },
};

function nameSheet(title, value, label, fn) {
  modal((b, close) => {
    const name = h('input', { value, placeholder: 'Name', 'aria-label': 'Name' }), err = h('div', { class: 'err' });
    const ok = h('button', { class: 'primary', onclick: () => withBusy(ok, async () => { if (!name.value.trim()) return; try { await fn(name.value.trim()); close(); } catch (e) { err.textContent = e.message; } }) }, label);
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') ok.click(); });
    b.append(h('h3', {}, title), name, err, h('div', { class: 'actions' }, h('button', { onclick: close }, 'Cancel'), ok));
  });
}
const again = () => go({ ...gal.page }, true);
function albumMenu(al) {
  const change = (what) => actions.run(async () => { await lib.api('PATCH', `/albums/${al.id}`, what); await gal.albumsChanged(); again(); });
  return [['pencil', 'Rename…', () => nameSheet('Rename Album', al.albumName, 'Rename', (n) => change({ albumName: n }))],
    ['file', 'Description…', () => modal((b, close) => { const t = h('textarea', { rows: '4', 'aria-label': 'Description' }); t.value = al.description || ''; b.append(h('h3', {}, 'Description'), t, h('div', { class: 'actions' }, h('button', { onclick: close }, 'Cancel'), h('button', { class: 'primary', onclick: () => { close(); change({ description: t.value }); } }, 'Save'))); })],
    ['pin', al.isPinned ? 'Unpin' : 'Pin to Top', () => change({ isPinned: !al.isPinned })],
    ['calendar', al.order === 'asc' ? 'Newest First' : 'Oldest First', () => change({ order: al.order === 'asc' ? 'desc' : 'asc' })],
    ['share', 'Share…', () => go({ page: 'immich', at: `/albums/${al.id}`, title: 'Share', from: true })], null,
    ['trash', 'Delete Album…', () => confirmSheet(`Delete “${al.albumName || 'Untitled'}”?`, 'The photos in it stay in your library.', 'Delete Album', async () => { await lib.api('DELETE', `/albums/${al.id}`); await gal.albumsChanged(); go({ page: 'albums' }); }), 'danger']];
}
const renamePerson = (p, done = again) => nameSheet(p.name ? 'Rename' : 'Who Is This?', p.name || '', 'Save', async (name) => { await lib.api('PATCH', `/people/${p.id}`, { name }); done(); });
function personMenu(p, done) {
  const change = (what, gone) => actions.run(async () => { await lib.api('PATCH', `/people/${p.id}`, what); done(gone); });
  return [['pencil', p.name ? 'Rename…' : 'Add a Name…', () => renamePerson(p, done)], [p.isFavorite ? 'heartFull' : 'heart', p.isFavorite ? 'Remove from Favorites' : 'Favorite', () => change({ isFavorite: !p.isFavorite })],
    ['person', 'Same Person As…', () => mergeSheet(p, done)], ['calendar', 'Birthday…', () => modal((b, close) => { const d = h('input', { type: 'date', value: p.birthDate || '', 'aria-label': 'Birthday' }); b.append(h('h3', {}, 'Birthday'), d, h('div', { class: 'actions' }, h('button', { onclick: close }, 'Cancel'), h('button', { class: 'primary', onclick: () => { close(); change({ birthDate: d.value || null }); } }, 'Save'))); })], null,
    ['close', p.isHidden ? 'Show Again' : 'Hide This Person', () => change({ isHidden: !p.isHidden }, true)]];
}
async function mergeSheet(p, done) {
  const all = [];
  for (let n = 1, more = true; more; n++) { const r = await actions.run(() => lib.get('/people', { page: n, size: 500 })); if (!r) return; all.push(...r.people); more = r.hasNextPage; }
  modal((b, close) => {
    const find = h('input', { placeholder: 'Find a person' }), rows = h('div', { class: 'choices scroll' });
    const draw = () => rows.replaceChildren(...all.filter((x) => x.id !== p.id && (x.name || '').toLowerCase().includes(find.value.trim().toLowerCase())).slice(0, 60).map((x) => h('button', { class: 'choice', onclick: () => { close();
      confirmSheet(`Join with ${x.name || 'this person'}?`, 'All photos of both are kept under one person. This can’t be undone.', 'Join', async () => { await lib.api('POST', `/people/${x.id}/merge`, { ids: [p.id] }); go({ page: 'person', id: x.id }); }); } }, h('img', { class: 'cover round', src: lib.face(x), alt: '' }), h('div', { class: 'name' }, personName(x)))));
    find.addEventListener('input', draw); draw();
    b.append(h('h3', {}, 'Same Person As…'), find, rows, h('div', { class: 'actions' }, h('button', { onclick: close }, 'Cancel'))); void done;
  });
}

// ---------- search hints ----------
function hideHints() { gal.hints?.classList.add('hidden'); }
let hintTimer;
function hint() {
  clearTimeout(hintTimer); const q = gal.search.value.trim(); if (!q) return hideHints();
  hintTimer = setTimeout(async () => {
    const people = await lib.get('/search/person', { name: q }).catch(() => []), albums = gal.albums.filter((a) => a.albumName.toLowerCase().includes(q.toLowerCase()));
    if (gal.search.value.trim() !== q || document.activeElement !== gal.search) return;
    const row = (pic, label, sub, to) => h('button', { onmousedown: (e) => { e.preventDefault(); hideHints(); gal.search.blur(); go(to); } }, pic, h('span', {}, label), h('span', { class: 'sub' }, sub));
    gal.hints.replaceChildren(row(icon('search'), `Search for “${q}”`, '', { page: 'search', q, kind: 'smart', only: '' }), ...people.slice(0, 5).map((p) => row(h('img', { class: 'cover round', src: lib.face(p), alt: '' }), personName(p), 'Person', { page: 'person', id: p.id })), ...albums.slice(0, 5).map((al) => row(coverOf(al), al.albumName, 'Album', { page: 'album', id: al.id })));
    gal.hints.classList.remove('hidden');
  }, 180);
}

// ---------- adding photos ----------
let adding = false;
async function addPhotos() { const files = await actions.run(() => pd.call('gallery:pick')); if (files?.length) add(files); }
async function add(paths) {
  if (adding) return say('Photos are still being added. Wait until that is done.');
  adding = true; const album = gal.page?.page === 'album' ? gal.page.id : null, drive = state.drive.id, who = state.current.id;
  try {
    const r = await pd.call('gallery:upload', paths), here = gal.open && state.drive?.id === drive && state.current?.id === who;
    if (album && here && r.added.length + r.known.length) await lib.api('PUT', `/albums/${album}/assets`, { ids: [...r.added, ...r.known] });
    const said = [r.added.length ? `${plural(r.added.length, 'item')} added.` : '', r.known.length ? `${r.known.length === 1 ? '1 was' : `${r.known.length} were`} already here.` : '', r.failed.length ? `${r.failed.length} could not be added: ${r.failed.slice(0, 3).map((f) => `${f.name} (${f.why})`).join(', ')}${r.failed.length > 3 ? '…' : ''}` : ''];
    toast(said.filter(Boolean).join(' ') || 'No photos or videos found there.', r.failed.length ? 12000 : 5000);
    if (here && r.added.length) for (const wait of [1000, 4000, 12000]) setTimeout(() => { if (gal.open && !viewer && !selection.size) gal.reload(true); }, wait); // pictures appear as Immich makes them
  } catch (e) { toast(e.message, 8000); } finally { adding = false; }
}
pd.on('gallery-progress', (p) => { if (p.done < p.total) toast(`${p.kind === 'upload' ? 'Adding' : 'Saving'} ${p.done + 1} of ${p.total}: ${p.name}`, 600000); });
let dragDepth = 0;
const isFiles = (e) => gal.open && [...(e.dataTransfer?.types || [])].includes('Files');
document.addEventListener('dragenter', (e) => { if (isFiles(e)) { dragDepth++; gal.drop.classList.remove('hidden'); } });
document.addEventListener('dragleave', (e) => { if (isFiles(e) && --dragDepth <= 0) { dragDepth = 0; gal.drop.classList.add('hidden'); } });
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => { e.preventDefault(); if (!isFiles(e)) return; dragDepth = 0; gal.drop.classList.add('hidden'); add([...e.dataTransfer.files].map((f) => pd.pathOf(f)).filter(Boolean)); });

pd.on('view:left', () => { if (gal.open && gal.page?.page === 'immich') goBack(); });

// ---------- keyboard ----------
document.addEventListener('keydown', (e) => {
  if (!gal.open || viewer || menuNow || !document.getElementById('modal').classList.contains('hidden')) return;
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName), ctrl = e.ctrlKey || e.metaKey;
  if ((e.key === '/' && !typing) || (ctrl && e.key === 'f')) { e.preventDefault(); gal.search.focus(); gal.search.select(); }
  if (typing) return;
  if (e.key === 'Escape') { if (selection.size) selection.clear(); }
  if (e.key === 'Delete' && selection.size) actions.trash(selection.list);
  if (ctrl && e.key === 'a' && gal.grid) { e.preventDefault(); selection.set(gal.grid.sections.flatMap((s) => s.assets || []), true); }
  if (ctrl && (e.key === '+' || e.key === '=')) { e.preventDefault(); resize(1); }
  if (ctrl && e.key === '-') { e.preventDefault(); resize(-1); }
});
/* global menuNow, blur */
