/* global h, icon, lib, blur, DATE, clock, describe, layoutSection, guessHeight, plural */
'use strict';
// The photo grid. It can hold tens of thousands of photos, because only those near the screen exist as elements.
const AHEAD = 700; // how far outside the screen photos are kept ready, in pixels

class Grid {
  /**
   * source: a Timeline or Results. head: an element that scrolls along on top.
   * on: { open(asset, tile), menu(asset, event), empty() } ; selection: see gallery.js
   */
  constructor(source, { selection, rowHeight, head, on, days = source.months }) {
    Object.assign(this, { source, selection, rowHeight, on, days, tiles: new Map(), heads: new Map(), pending: new Set() });
    this.canvas = h('div', { class: 'canvas' });
    this.top = h('div', { class: 'grid-top' }, head || null);
    this.scroller = h('div', { class: 'scroller', tabindex: '-1' }, this.top, this.canvas);
    this.scrub = this.makeScrubber();
    this.el = h('div', { class: 'grid-area' }, this.scroller, this.scrub.el);
    this.scroller.addEventListener('scroll', () => this.scrolled(), { passive: true });
    this.sized = new ResizeObserver(() => this.resize());
    this.sized.observe(this.scroller); this.sized.observe(this.top);
    this.canvas.addEventListener('click', (e) => this.click(e));
    this.canvas.addEventListener('contextmenu', (e) => { const a = this.assetAt(e); if (a) { e.preventDefault(); this.on.menu(a, e); } });
    this.canvas.addEventListener('keydown', (e) => this.key(e));
    this.canvas.addEventListener('pointerdown', (e) => this.sweepFrom(e));
    this.scroller.addEventListener('wheel', (e) => { if (e.ctrlKey) { e.preventDefault(); this.on.zoom?.(e.deltaY < 0 ? 1 : -1); } }, { passive: false });
  }

  destroy() { this.gone = true; this.sized.disconnect(); clearTimeout(this.calm); this.clear(); }
  get width() { return this.canvas.clientWidth; }
  get sections() { return this.source.sections; }

  // ---------- layout ----------
  resize() {
    const w = this.width, view = this.scroller.clientHeight, off = this.top.offsetHeight;
    if (!w || !view || (w === this.w && view === this.view && off === this.off)) return;
    const again = w !== this.w;
    this.view = view; this.off = off;
    if (again) this.relayout(); else { this.measure(); this.draw(); }
  }
  /** Lays everything out anew, with the photo at the top of the screen staying there. */
  relayout() {
    const anchor = this.w ? this.anchor() : null;
    this.w = this.width;
    if (!this.w) return;
    for (const s of this.sections) s.plan = null;
    this.measure();
    if (anchor) this.reveal(anchor.id, anchor.at);
    this.clear(); this.draw();
  }
  measure() {
    let y = 0;
    for (const s of this.sections) {
      if (s.assets) { if (!s.plan || s.plan.of !== s.assets || s.plan.w !== this.w) { s.plan = layoutSection(s.assets, this.w, this.rowHeight, { days: this.days, top: this.source.months ? undefined : 0 }); s.plan.of = s.assets; s.plan.w = this.w; } s.height = s.plan.height; }
      else s.height = guessHeight(s.count, this.w, this.rowHeight, this.days);
      s.top = y; y += s.height;
    }
    this.height = y;
    this.canvas.style.height = `${y}px`;
    this.scrub.update();
  }
  /** Photos of this section arrived, or some went away: move what is below, without the screen jumping. */
  changed(section) {
    if (!this.w || this.gone) return;
    const at = this.scroller.scrollTop - this.off, above = section && section.top + section.height <= at + 1, before = this.height;
    this.measure();
    if (above) this.scroller.scrollTop += this.height - before;
    this.queueDraw();
  }
  anchor() {
    const y = this.scroller.scrollTop - this.off;
    if (y <= 0) return null;
    for (const s of this.sections) if (s.plan && s.top + s.height > y) for (const r of s.plan.rows) if (s.top + r.y + r.h > y) return { id: r.items[0].a.id, at: s.top + r.y - y };
    return null;
  }
  find(id) {
    for (const s of this.sections) if (s.plan) for (const r of s.plan.rows) for (const it of r.items) if (it.a.id === id) return { s, r, it };
    return null;
  }
  reveal(id, at) {
    const f = this.find(id); if (!f) return;
    const y = f.s.top + f.r.y + this.off;
    if (at !== undefined) this.scroller.scrollTop = y - at;
    else if (y < this.scroller.scrollTop + 60 || y + f.r.h > this.scroller.scrollTop + this.view - 40) this.scroller.scrollTop = y - (this.view - f.r.h) / 2;
    this.draw();
  }
  goTo(key) { const s = this.sections.find((x) => x.key === key); if (s) { this.scroller.scrollTop = s.top + this.off - 4; this.draw(); } }

  // ---------- drawing ----------
  scrolled() {
    const y = this.scroller.scrollTop, now = performance.now();
    this.fast = Math.abs(y - (this.lastY || 0)) / Math.max(1, now - (this.lastT || 0)) > 6; // pixels per millisecond
    this.lastY = y; this.lastT = now;
    clearTimeout(this.calm); this.calm = setTimeout(() => { this.fast = false; this.draw(); }, 110);
    this.queueDraw(); this.on.scroll?.(y);
  }
  queueDraw() { if (!this.queued) { this.queued = true; requestAnimationFrame(() => { this.queued = false; if (!this.gone) this.draw(); }); } }
  draw() {
    if (!this.w) return;
    const from = this.scroller.scrollTop - this.off - AHEAD, to = from + this.view + 2 * AHEAD;
    const keep = new Set(), keepHeads = new Set();
    for (const s of this.sections) {
      if (s.top + s.height < from) continue;
      if (s.top > to) break;
      if (!s.assets && !this.fast) this.fetch(s);
      if (this.source.months) { keepHeads.add(s.key); this.head(s.key, () => h('h2', { class: 'month' }, DATE.month.format(s.time)), 0, s.top); }
      if (!s.plan) { keepHeads.add(`${s.key}-wait`); this.head(`${s.key}-wait`, () => h('div', { class: 'waiting', style: `height:${Math.max(0, s.height - 90)}px` }), 0, s.top + 58); continue; }
      for (const d of s.plan.heads) {
        const y = s.top + d.y; if (y + 60 < from || y > to) continue;
        const key = `${s.key}-${d.assets[0].id}`; keepHeads.add(key);
        this.head(key, () => this.dayHead(d), d.x, y, d.w);
      }
      for (const r of s.plan.rows) {
        const y = s.top + r.y; if (y + r.h < from || y > to) continue;
        for (const it of r.items) { keep.add(it.a.id); this.tile(it, y, r.h); }
      }
    }
    for (const [id, t] of this.tiles) if (!keep.has(id)) { this.drop(t); this.tiles.delete(id); }
    for (const [k, e] of this.heads) if (!keepHeads.has(k)) { e.remove(); this.heads.delete(k); }
    if (!this.fast) { for (const t of this.pending) this.show(t); this.pending.clear(); }
    this.scrub.follow();
    if (this.source.more && this.source.next && to > this.height) this.source.more().then((got) => { if (got) this.changed(); });
  }
  fetch(s) {
    if (s.loading || (s.failed && performance.now() - s.failed < 4000)) return;
    this.source.load(s).then(() => this.changed(s), () => { s.failed = performance.now(); setTimeout(() => !this.gone && this.queueDraw(), 4100); });
  }
  head(key, make, x, y, w) {
    let e = this.heads.get(key);
    if (!e) { e = make(); this.heads.set(key, e); this.canvas.append(e); }
    e.style.transform = `translate(${x}px, ${y}px)`; if (w) e.style.width = `${w}px`;
  }
  dayHead(d) {
    const cities = [...new Set(d.assets.map((a) => a.city).filter(Boolean))];
    const all = () => d.assets.every((a) => this.selection.has(a.id));
    return h('div', { class: 'day' }, h('span', { class: 'date' }, DATE.day.format(d.assets[0].time)), cities.length ? h('span', { class: 'place' }, cities.slice(0, 2).join(', ')) : null,
      h('button', { class: 'pick-day', title: 'Select this day', 'aria-label': `Select ${DATE.day.format(d.assets[0].time)}`, onclick: () => this.selection.set(d.assets, !all()) }, icon('check')));
  }
  tile(it, y, height) {
    let t = this.tiles.get(it.a.id);
    if (!t) {
      const a = it.a;
      t = h('div', { class: 'ph', role: 'button', tabindex: '0', 'aria-label': describe(a), 'data-id': a.id });
      t.asset = a;
      if (a.hash) t.style.backgroundImage = blur(a);
      this.marks(t);
      this.tiles.set(a.id, t); this.canvas.append(t);
      if (this.fast) this.pending.add(t); else this.show(t);
    }
    t.style.transform = `translate(${it.x}px, ${y}px)`; t.style.width = `${it.w}px`; t.style.height = `${height}px`;
  }
  show(t) {
    if (t.img) return;
    const img = t.img = new Image();
    img.alt = ''; img.draggable = false; img.decoding = 'async';
    img.onload = () => img.classList.add('in');
    let tries = 0; // a network drive can miss a picture now and then
    img.onerror = () => { if (tries++ < 2 && t.asset.hash) setTimeout(() => { if (t.isConnected) img.src = `${lib.thumb(t.asset.id)}&again=${tries}`; }, 700 * tries); else if (!t.asset.hash) t.classList.add('missing'); };
    img.src = lib.thumb(t.asset.id);
    if (img.complete) img.classList.add('in', 'now');
    t.prepend(img);
  }
  drop(t) { this.pending.delete(t); if (t.img && !t.img.complete) t.img.src = ''; t.remove(); } // stops loading what nobody looks at
  clear() { for (const t of this.tiles.values()) this.drop(t); for (const e of this.heads.values()) e.remove(); this.tiles.clear(); this.heads.clear(); }
  marks(t) {
    const a = t.asset, picked = this.selection.has(a.id);
    t.querySelectorAll('.pick, .mark').forEach((e) => e.remove());
    t.classList.toggle('picked', picked); t.setAttribute('aria-pressed', String(picked));
    t.append(h('span', { class: 'pick' }, icon('check')));
    if (a.video) t.append(h('span', { class: 'mark time' }, clock(a.duration)));
    else if (a.live) t.append(h('span', { class: 'mark time' }, 'LIVE'));
    else if (a.stack) t.append(h('span', { class: 'mark time' }, icon('stack'), String(a.stack.count)));
    if (a.favorite) t.append(h('span', { class: 'mark heart' }, icon('heartFull')));
  }
  /** After a change to photos or the selection. */
  repaint() { for (const t of this.tiles.values()) this.marks(t); this.el.classList.toggle('picking', this.selection.size > 0); }

  // ---------- mouse and keyboard ----------
  assetAt(e) { const t = e.target.closest?.('.ph'); return t ? t.asset : null; }
  click(e) {
    const a = this.assetAt(e); if (!a || this.swept) { this.swept = false; return; }
    if (e.shiftKey && this.selection.last) return this.selection.range(this, a);
    if (e.target.closest('.pick') || e.ctrlKey || e.metaKey || this.selection.size) return this.selection.set([a], !this.selection.has(a.id));
    this.on.open(a, e.target.closest('.ph'));
  }
  /** Dragging over photos selects them, once a selection was started. */
  sweepFrom(e) {
    const a = this.assetAt(e); this.swept = false;
    if (!a || e.button || e.shiftKey || !this.selection.size) return;
    const want = !this.selection.has(a.id);
    const move = (m) => {
      const t = document.elementFromPoint(m.clientX, m.clientY)?.closest?.('.ph');
      if (t && t.asset && (t.asset !== a || this.swept)) { this.swept = true; this.selection.set([a, t.asset], want); }
    };
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
    addEventListener('pointermove', move); addEventListener('pointerup', up);
  }
  key(e) {
    const t = e.target.closest('.ph'); if (!t) return;
    if (e.key === 'Enter') { e.preventDefault(); return this.on.open(t.asset, t); }
    if (e.key === ' ') { e.preventDefault(); return this.selection.set([t.asset], !this.selection.has(t.asset.id)); }
    const step = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] }[e.key];
    if (!step) return;
    e.preventDefault();
    const { s, r, it } = this.find(t.asset.id);
    let to;
    if (step[0]) to = this.beside(t.asset, step[0]);
    else {
      const rows = this.sections.flatMap((x) => (x.plan ? x.plan.rows.map((row) => ({ row, y: x.top + row.y })) : []));
      const y = s.top + r.y, mid = it.x + it.w / 2, next = step[1] > 0 ? rows.filter((x) => x.y > y + 1) : rows.filter((x) => x.y < y - 1);
      if (!next.length) return;
      const line = next.reduce((b, x) => (step[1] > 0 ? Math.min(b, x.y) : Math.max(b, x.y)), step[1] > 0 ? Infinity : -Infinity);
      const items = next.filter((x) => x.y === line).flatMap((x) => x.row.items);
      to = items.reduce((b, i) => (Math.abs(i.x + i.w / 2 - mid) < Math.abs(b.x + b.w / 2 - mid) ? i : b)).a;
    }
    if (to) { this.reveal(to.id); this.tiles.get(to.id)?.focus({ preventScroll: true }); }
  }
  /** The photo before (-1) or after (1) this one among those loaded. */
  beside(a, step) {
    let i = this.sections.findIndex((s) => s.assets && s.assets.includes(a)); if (i < 0) return null;
    const j = this.sections[i].assets.indexOf(a) + step;
    if (this.sections[i].assets[j]) return this.sections[i].assets[j];
    for (i += step; this.sections[i]; i += step) { const l = this.sections[i].assets; if (l && l.length) return l[step > 0 ? 0 : l.length - 1]; if (!l) return null; }
    return null;
  }

  // ---------- the years along the edge ----------
  makeScrubber() {
    const thumb = h('div', { class: 'scrub-thumb' }), label = h('div', { class: 'scrub-label' }), years = h('div', { class: 'scrub-years' });
    const el = h('div', { class: 'scrub', 'aria-hidden': 'true' }, years, thumb, label);
    const max = () => Math.max(1, this.off + this.height - this.view);
    const at = (e) => { const b = el.getBoundingClientRect(); this.scroller.scrollTop = Math.min(1, Math.max(0, (e.clientY - b.top - 14) / (b.height - 28))) * max(); };
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault(); el.setPointerCapture(e.pointerId); el.classList.add('held'); at(e);
      const up = () => { el.classList.remove('held'); el.removeEventListener('pointermove', at); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); };
      el.addEventListener('pointermove', at); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    });
    return {
      el,
      update: () => {
        const long = this.source.months && this.height > this.view * 2.5;
        el.classList.toggle('hidden', !long); this.el?.classList.toggle('long', !!long);
        if (!long) return;
        const room = el.clientHeight - 28; let last = -99, year = null;
        years.replaceChildren(...this.sections.flatMap((s) => {
          const y = new Date(s.time).getUTCFullYear(); if (y === year) return [];
          year = y; const p = 14 + Math.min(1, (s.top + this.off) / max()) * room;
          if (p - last < 20 || p > room + 14) return [];
          last = p; return [h('span', { style: `top:${p}px` }, String(y))];
        }));
      },
      follow: () => {
        const y = this.scroller.scrollTop, p = 14 + Math.min(1, y / max()) * (el.clientHeight - 28);
        thumb.style.transform = `translateY(${p}px)`; label.style.transform = `translateY(${p}px)`;
        let now = this.sections[0]; for (const s of this.sections) { if (s.top > y - this.off + 80) break; now = s; }
        if (now) label.textContent = DATE.monthShort.format(now.time);
      },
    };
  }
}
