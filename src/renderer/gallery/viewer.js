/* global h, icon, lib, blur, DATE, clock, describe, topBar, tool, say, modal, withBusy, actions, menuAt, fmtBytes, go, personName, fromAsset, state, plural */
'use strict';
// One photo or video over the whole window, with the others along the bottom.
let viewer = null; // the open one

class Viewer {
  /** grid: where the photo was opened from; it decides what comes before and after. */
  constructor(grid, asset, tile) {
    Object.assign(this, { grid, info: localStorage.getItem('gallery-info') === '1' });
    this.name = h('div', { class: 'vtitle' });
    this.heart = tool('heart', 'Favorite', () => actions.favorite([this.a]));
    this.infoBtn = tool('info', 'Info', () => this.toggleInfo());
    this.stage = h('div', { class: 'stage' }); this.strip = h('div', { class: 'strip' }); this.stackRow = h('div', { class: 'stackrow glass hidden' });
    this.panel = h('aside', { class: 'vinfo', 'aria-label': 'Info' });
    this.prevBtn = h('button', { class: 'glass turn prev', title: 'Previous', 'aria-label': 'Previous', onclick: () => this.step(-1) }, icon('back'));
    this.nextBtn = h('button', { class: 'glass turn next', title: 'Next', 'aria-label': 'Next', onclick: () => this.step(1) }, icon('forward'));
    this.el = h('div', { class: 'viewer', role: 'dialog', 'aria-label': 'Photo' },
      topBar('Photos', () => this.close(), this.name, h('div', { class: 'spacer' }), this.heart, tool('albumAdd', 'Add to Album', () => actions.addToAlbum([this.a])), this.infoBtn,
        tool('trash', 'Delete', () => actions.trash([this.a])), tool('more', 'More', (e) => this.menu(e))),
      h('div', { class: 'vmain' }, h('div', { class: 'vcol' }, h('div', { class: 'stagebox' }, this.stage, this.prevBtn, this.nextBtn, this.stackRow), this.strip), this.panel));
    this.stage.addEventListener('wheel', (e) => { e.preventDefault(); this.zoomBy(e.deltaY < 0 ? 1.2 : 1 / 1.2, e); }, { passive: false });
    this.stage.addEventListener('dblclick', (e) => this.zoomBy(this.zoom > 1 ? 0 : 2.5, e));
    this.stage.addEventListener('pointerdown', (e) => this.pan(e));
    this.stage.addEventListener('contextmenu', (e) => this.menu(e));
    this.onkey = (e) => this.key(e);
    document.addEventListener('keydown', this.onkey);
    this.from = document.activeElement;
    document.body.append(this.el);
    this.el.classList.toggle('with-info', this.info);
    this.show(asset);
    if (tile) this.fly(tile.getBoundingClientRect(), false);
  }

  close(quiet) {
    if (viewer !== this) return;
    viewer = null; this.stopShow(); document.removeEventListener('keydown', this.onkey);
    this.stage.querySelector('video')?.pause();
    if (quiet) return this.el.remove();
    const home = this.home || this.a;
    this.grid.reveal(home.id);
    const tile = this.grid.tiles.get(home.id);
    if (tile && this.zoom === 1) { this.fly(tile.getBoundingClientRect(), true); tile.focus({ preventScroll: true }); }
    this.el.classList.add('leaving'); setTimeout(() => this.el.remove(), 240);
  }
  /** The photo grows out of its place in the grid, and goes back to it. */
  fly(box, back) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const now = this.pic.getBoundingClientRect(); if (!now.width || !box.width) return;
    const small = { transform: `translate(${box.left + box.width / 2 - now.left - now.width / 2}px, ${box.top + box.height / 2 - now.top - now.height / 2}px) scale(${box.width / now.width}, ${box.height / now.height})` };
    this.pic.animate(back ? [{ transform: 'none' }, small] : [small, { transform: 'none' }], { duration: back ? 240 : 320, easing: 'cubic-bezier(.32,.72,0,1)', fill: back ? 'forwards' : 'none' });
  }

  // ---------- the photo ----------
  show(a, inStack) {
    this.a = a; if (!inStack) this.home = a;
    this.zoom = 1; this.x = this.y = 0;
    this.el.classList.remove('zoomed');
    const turn = this.turn = (this.turn || 0) + 1;
    const fit = h('div', { class: 'fit', style: `--ratio:${a.ratio}` }); this.pic = fit;
    if (a.video) {
      const v = h('video', { src: lib.video(a.id), poster: lib.preview(a.id), controls: true, autoplay: true, playsinline: true, controlslist: 'nodownload noremoteplayback' });
      v.volume = Number(localStorage.getItem('gallery-volume') ?? 1);
      v.addEventListener('volumechange', () => localStorage.setItem('gallery-volume', v.muted ? 0 : v.volume));
      v.addEventListener('ended', () => { if (this.playing) this.step(1); });
      v.addEventListener('error', () => { if (turn === this.turn) fit.replaceChildren(h('div', { class: 'cannot' }, 'This video can’t be played here yet. Immich may still be preparing it.')); });
      fit.append(v);
    } else {
      if (a.hash) fit.style.backgroundImage = blur(a);
      const small = h('img', { src: lib.thumb(a.id), alt: '', draggable: 'false' }), big = h('img', { alt: describe(a), draggable: 'false', class: 'big' });
      big.onload = () => { big.classList.add('in'); }; big.onerror = () => { if (turn === this.turn && !small.naturalWidth) fit.append(h('div', { class: 'cannot' }, 'This photo has no preview yet.')); };
      big.src = lib.preview(a.id); fit.append(small, big);
      if (a.live) fit.append(h('button', { class: 'glass livebtn', title: 'Play the live photo', onclick: () => this.playLive(fit, a) }, icon('live'), 'LIVE'));
    }
    this.stage.replaceChildren(fit);
    this.name.replaceChildren(h('strong', {}, a.city || DATE.dayYear.format(a.time)), h('span', {}, a.city ? `${DATE.dayYear.format(a.time)}, ${DATE.time.format(a.time)}` : DATE.time.format(a.time)));
    this.paint(); this.drawStrip();
    if (!inStack) this.drawStack(a);
    if (this.info) this.drawInfo();
    for (const step of [1, -1]) { const n = this.grid.beside(a, step); if (n && !n.video) new Image().src = lib.preview(n.id); }
    if (this.playing) this.tick();
  }
  playLive(fit, a) {
    fit.querySelector('video')?.remove();
    const v = h('video', { src: lib.video(a.live), autoplay: true, playsinline: true, class: 'livevideo' });
    v.onended = v.onerror = () => v.remove(); fit.append(v);
  }
  paint() {
    this.heart.replaceChildren(icon(this.a.favorite ? 'heartFull' : 'heart')); this.heart.classList.toggle('loved', !!this.a.favorite);
    this.heart.setAttribute('aria-pressed', String(!!this.a.favorite));
    this.infoBtn.setAttribute('aria-pressed', String(this.info));
    this.prevBtn.classList.toggle('hidden', !this.grid.beside(this.home, -1)); this.nextBtn.classList.toggle('hidden', !this.grid.beside(this.home, 1));
  }
  async step(n) {
    let to = this.grid.beside(this.home, n);
    if (!to) { // the next month is not here yet
      const s = this.grid.sections, i = s.findIndex((x) => x.assets && x.assets.includes(this.home)), next = s[i + n];
      if (next && !next.assets) { await this.grid.source.load(next); this.grid.changed(next); to = this.grid.beside(this.home, n); }
      else if (n > 0 && this.grid.source.more && await this.grid.source.more()) { this.grid.changed(); to = this.grid.beside(this.home, n); }
    }
    if (to && viewer === this) this.show(to); else this.stopShow();
  }
  /** The photos around this one, for the strip at the bottom. */
  drawStrip() {
    const list = [this.home];
    for (const step of [-1, 1]) for (let a = this.home, i = 0; i < 14 && (a = this.grid.beside(a, step)); i++) if (step < 0) list.unshift(a); else list.push(a);
    const old = new Map([...this.strip.children].map((e) => [e.dataset.id, e]));
    this.strip.replaceChildren(...list.map((a) => {
      const e = old.get(a.id) || h('button', { class: 'st', 'data-id': a.id, 'aria-label': describe(a), tabindex: '-1', style: `background-image:${blur(a)}`, onclick: () => this.show(a) }, h('img', { src: lib.thumb(a.id), alt: '' }));
      e.classList.toggle('now', a === this.home); return e;
    }));
    const now = this.strip.querySelector('.now');
    this.strip.style.setProperty('--shift', `${-(now.offsetLeft + now.offsetWidth / 2)}px`);
  }
  async drawStack(a) {
    this.stackRow.classList.add('hidden');
    if (!a.stack) return;
    const s = await lib.get(`/stacks/${a.stack.id}`).catch(() => null);
    if (!s || viewer !== this || this.home !== a) return;
    const all = s.assets.map((x) => (x.id === a.id ? a : fromAsset(x)));
    this.stackRow.replaceChildren(...all.map((x) => h('button', { 'aria-label': describe(x), onclick: (e) => { this.stackRow.querySelector('.now')?.classList.remove('now'); e.currentTarget.classList.add('now'); this.show(x, true); }, class: x === a ? 'now' : '' }, h('img', { src: lib.thumb(x.id), alt: '' }))));
    this.stackRow.classList.remove('hidden');
  }

  // ---------- zoom ----------
  zoomBy(f, e) {
    if (this.a.video) return;
    const old = this.zoom, z = this.zoom = f ? Math.min(12, Math.max(1, old * f)) : 1;
    const b = this.stage.getBoundingClientRect(), px = e ? e.clientX - b.left - b.width / 2 : 0, py = e ? e.clientY - b.top - b.height / 2 : 0;
    this.x = z === 1 ? 0 : px - (px - this.x) * z / old; this.y = z === 1 ? 0 : py - (py - this.y) * z / old;
    this.place(true);
    if (z > 1.4 && !this.pic.querySelector('.sharp')) { // from here on the preview is not enough
      const a = this.a, sharp = h('img', { class: 'big sharp', alt: '', draggable: 'false' });
      sharp.onload = () => sharp.classList.add('in');
      sharp.onerror = () => { if (sharp.src !== lib.original(a.id)) sharp.src = lib.original(a.id); else sharp.remove(); };
      sharp.src = lib.full(a.id); this.pic.append(sharp);
    }
  }
  place(smooth) {
    const b = this.stage.getBoundingClientRect(), z = this.zoom, w = this.pic.offsetWidth * z, ht = this.pic.offsetHeight * z;
    const mx = Math.max(0, (w - b.width) / 2), my = Math.max(0, (ht - b.height) / 2);
    this.x = Math.min(mx, Math.max(-mx, this.x)); this.y = Math.min(my, Math.max(-my, this.y));
    this.pic.style.transition = smooth ? 'transform .18s ease-out' : 'none';
    this.pic.style.transform = z === 1 ? '' : `translate(${this.x}px, ${this.y}px) scale(${z})`;
    this.el.classList.toggle('zoomed', z > 1);
  }
  pan(e) {
    if (e.button || this.zoom === 1) return;
    e.preventDefault(); let { clientX: x, clientY: y } = e;
    const move = (m) => { this.x += m.clientX - x; this.y += m.clientY - y; x = m.clientX; y = m.clientY; this.place(); };
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
    addEventListener('pointermove', move); addEventListener('pointerup', up);
  }

  // ---------- slideshow ----------
  startShow() { this.playing = true; this.el.classList.add('playing'); document.documentElement.requestFullscreen?.().catch(() => undefined); this.tick(); }
  stopShow() { if (!this.playing) return; this.playing = false; clearTimeout(this.timer); this.el.classList.remove('playing'); if (document.fullscreenElement) document.exitFullscreen(); }
  tick() { clearTimeout(this.timer); if (!this.a.video) this.timer = setTimeout(() => this.step(1), 4500); }

  key(e) {
    if (!document.getElementById('modal').classList.contains('hidden') || document.querySelector('.menu')) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) { if (e.key === 'Escape') e.target.blur(); return; }
    const video = this.stage.querySelector('.fit > video:not(.livevideo)');
    const act = {
      Escape: () => (this.playing ? this.stopShow() : this.zoom > 1 ? this.zoomBy(0) : this.close()),
      ArrowLeft: () => this.step(-1), ArrowRight: () => this.step(1), i: () => this.toggleInfo(), f: () => actions.favorite([this.a]), Delete: () => actions.trash([this.a]),
      ' ': () => (video ? (video.paused ? video.play() : video.pause()) : this.playing ? this.stopShow() : this.close()),
      '+': () => this.zoomBy(1.4), '=': () => this.zoomBy(1.4), '-': () => this.zoomBy(1 / 1.4), 0: () => this.zoomBy(0),
    }[e.key];
    if (act && !e.ctrlKey && !e.metaKey) { e.preventDefault(); e.stopPropagation(); act(); }
  }
  menu(e) {
    e.preventDefault();
    menuAt(e, [['play', 'Slideshow', () => this.startShow()], null, ...actions.menu([this.a], { single: true })]);
  }

  // ---------- info ----------
  toggleInfo() { this.info = !this.info; localStorage.setItem('gallery-info', this.info ? '1' : '0'); this.el.classList.toggle('with-info', this.info); this.paint(); if (this.info) this.drawInfo(); if (this.zoom > 1) this.zoomBy(0); }
  fillInfo(...what) { this.panel.replaceChildren(h('div', { class: 'vinner' }, ...what)); }
  async drawInfo() {
    const a = this.a, still = () => viewer === this && this.a === a && this.info;
    let d, albums;
    try { [d, albums] = await Promise.all([lib.get(`/assets/${a.id}`), lib.get('/albums', { assetId: a.id })]); }
    catch (e) { if (still()) this.fillInfo(h('p', { class: 'muted' }, e.message)); return; }
    if (!still()) return;
    const x = d.exifInfo || {}, mine = d.ownerId === state.current.id;
    const text = h('textarea', { rows: '2', placeholder: 'Add a description', 'aria-label': 'Description', disabled: !mine }); text.value = x.description || '';
    text.addEventListener('change', () => actions.run(() => lib.api('PATCH', `/assets/${a.id}`, { description: text.value })));
    const row = (sym, title, sub, act) => h(act ? 'button' : 'div', { class: 'irow', onclick: act }, icon(sym), h('div', {}, h('div', { class: 'ititle' }, title), sub ? h('div', { class: 'sub' }, sub) : null));
    const camera = [x.make && x.model && !x.model.toLowerCase().startsWith(x.make.toLowerCase()) ? x.make : null, x.model].filter(Boolean).join(' ');
    const shot = [x.fNumber ? `ƒ/${x.fNumber}` : null, x.exposureTime ? `${x.exposureTime} s` : null, x.focalLength ? `${Math.round(x.focalLength * 10) / 10} mm` : null, x.iso ? `ISO ${x.iso}` : null].filter(Boolean).join('  ·  ');
    const size = [d.width && d.height ? `${d.width} × ${d.height}` : null, x.fileSizeInByte ? fmtBytes(x.fileSizeInByte) : null, d.duration ? clock(d.duration) : null].filter(Boolean).join('  ·  ');
    const people = (d.people || []).filter((p) => !p.isHidden);
    this.fillInfo(text,
      row('calendar', DATE.full.format(a.time), `${DATE.time.format(a.time)}${x.timeZone ? ` · ${x.timeZone}` : ''}`, mine ? () => actions.editDate([a], d) : null),
      row('pin', [x.city, x.country].filter(Boolean).join(', ') || 'No place', x.latitude ? 'Show on the map' : mine ? 'Add a place' : null,
        x.latitude ? () => { this.close(true); go({ page: 'immich', at: `/map#14/${x.latitude}/${x.longitude}`, title: 'Map', from: true }); } : mine ? () => actions.editPlace([a]) : null),
      camera || shot ? row('camera', camera || 'Camera', shot) : null,
      row('file', d.originalFileName, size),
      people.length ? h('h4', {}, 'People') : null,
      people.length ? h('div', { class: 'ipeople' }, people.map((p) => h('button', { onclick: () => { this.close(true); go({ page: 'person', id: p.id }); } }, h('img', { src: lib.face(p), alt: '' }), h('span', {}, personName(p))))) : null,
      albums.length ? h('h4', {}, 'Albums') : null,
      albums.map((al) => h('button', { class: 'irow', onclick: () => { this.close(true); go({ page: 'album', id: al.id }); } }, h('img', { class: 'icover', src: al.albumThumbnailAssetId ? lib.thumb(al.albumThumbnailAssetId) : '', alt: '' }), h('div', {}, h('div', { class: 'ititle' }, al.albumName || 'Untitled'), h('div', { class: 'sub' }, plural(al.assetCount, 'item'))))));
  }
}
