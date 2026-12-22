/* global h, lib, icon, modal, withBusy, state, plural, viewer, gal, pd, go, selection, DATE */
'use strict';
// What can be done with photos: one place for the bar, the menus and the keyboard. Every change goes to Immich first.

/** A message at the bottom, with an optional button such as Undo. */
function say(text, action) {
  const t = document.getElementById('toast');
  t.replaceChildren(h('span', {}, text), ...(action ? [h('button', { class: 'ghost small', onclick: () => { t.classList.add('hidden'); action.fn(); } }, action.label)] : []));
  t.classList.remove('hidden'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.add('hidden'), action ? 8000 : 4000);
}
function confirmSheet(title, text, label, fn) {
  modal((b, close) => {
    const err = h('div', { class: 'err' });
    b.append(h('h3', {}, title), h('p', { class: 'muted', style: 'margin:0' }, text), err, h('div', { class: 'actions' }, h('button', { onclick: close }, 'Cancel'),
      h('button', { class: 'primary destructive', onclick: (e) => withBusy(e.currentTarget, async () => { try { await fn(); close(); } catch (x) { err.textContent = x.message; } }) }, label)));
  });
}

let menuNow = null;
function closeMenu() { if (!menuNow) return; menuNow.el.remove(); removeEventListener('pointerdown', menuNow.away, true); document.removeEventListener('keydown', menuNow.key, true); menuNow.from?.focus?.({ preventScroll: true }); menuNow = null; }
/** items: [symbol, label, action, 'danger'?] or null for a line between groups. Opens under a button, or at the mouse. */
function menuAt(e, items) {
  closeMenu();
  const clean = items.filter((x, i, l) => x !== undefined && !(x === null && (i === 0 || i === l.length - 1 || l[i - 1] === null)));
  const el = h('div', { class: 'menu', role: 'menu' }, clean.map((x) => (x === null ? h('hr') : h('button', { role: 'menuitem', class: x[3] || '', onclick: () => { closeMenu(); x[2](); } }, icon(x[0]), x[1]))));
  document.body.append(el);
  const b = e.type === 'contextmenu' ? null : e.currentTarget.getBoundingClientRect();
  const x = b ? b.right - el.offsetWidth : e.clientX, y = b ? b.bottom + 6 : e.clientY;
  el.style.left = `${Math.max(8, Math.min(x, innerWidth - el.offsetWidth - 8))}px`; el.style.top = `${Math.max(8, Math.min(y, innerHeight - el.offsetHeight - 8))}px`;
  const rows = [...el.querySelectorAll('button')];
  menuNow = { el, from: document.activeElement, away: (d) => { if (!el.contains(d.target)) closeMenu(); }, key: (k) => {
    const at = rows.indexOf(document.activeElement);
    if (k.key === 'Escape') closeMenu(); else if (k.key === 'ArrowDown') rows[(at + 1) % rows.length].focus(); else if (k.key === 'ArrowUp') rows[(at - 1 + rows.length) % rows.length].focus(); else if (k.key === 'Tab') closeMenu(); else return;
    k.preventDefault(); k.stopPropagation();
  } };
  addEventListener('pointerdown', menuNow.away, true); document.addEventListener('keydown', menuNow.key, true);
  if (!b) return; rows[0]?.focus({ preventScroll: true });
}

const ids = (list) => list.map((a) => a.id);
const actions = {
  async run(fn) { try { return await fn(); } catch (e) { say(e.message); return undefined; } },
  /** Photos left the list on screen: take them out, and move an open viewer to the next one. */
  gone(list) {
    const out = new Set(ids(list));
    if (viewer && out.has(viewer.home.id)) {
      const g = viewer.grid; let to = null;
      for (const step of [1, -1]) for (let a = viewer.home; !to && (a = g.beside(a, step));) if (!out.has(a.id)) to = a;
      gal.grid?.source.remove(out); gal.grid?.changed();
      if (to) viewer.show(to); else viewer.close();
    } else { gal.grid?.source.remove(out); gal.grid?.changed(); }
    selection.clear(); gal.counted?.(); gal.noteIfEmpty?.();
  },
  async favorite(list) {
    const on = !list.every((a) => a.favorite);
    await actions.run(async () => {
      await lib.api('PATCH', '/assets', { ids: ids(list), isFavorite: on });
      list.forEach((a) => { a.favorite = on; });
      if (gal.page?.page === 'favorites' && !on) return actions.gone(list);
      gal.grid?.repaint(); viewer?.paint(); if (!viewer) selection.clear();
    });
  },
  async visibility(list, to) {
    await actions.run(async () => {
      const was = list[0].visibility || 'timeline';
      await lib.api('PATCH', '/assets', { ids: ids(list), visibility: to });
      actions.gone(list);
      const where = { archive: 'moved to the archive', timeline: 'back in your photos', locked: 'moved to the locked folder' }[to];
      say(`${plural(list.length, 'item')} ${where}.`, to === 'locked' ? null : { label: 'Undo', fn: () => actions.run(async () => { await lib.api('PATCH', '/assets', { ids: ids(list), visibility: was }); await gal.reload(); }) });
    });
  },
  async trash(list) {
    if (gal.page?.page === 'trash') return actions.forever(list);
    await actions.run(async () => {
      await lib.api('DELETE', '/assets', { ids: ids(list) }); actions.gone(list);
      say(`${plural(list.length, 'item')} moved to the trash.`, { label: 'Undo', fn: () => actions.run(async () => { await lib.api('POST', '/trash/restore/assets', { ids: ids(list) }); await gal.reload(); }) });
    });
  },
  forever(list) {
    confirmSheet(`Delete ${plural(list.length, 'item')} for good?`, 'The files are erased from the drive. This can’t be undone.', 'Delete', async () => { await lib.api('DELETE', '/assets', { ids: ids(list), force: true }); actions.gone(list); });
  },
  restore: (list) => actions.run(async () => { await lib.api('POST', '/trash/restore/assets', { ids: ids(list) }); actions.gone(list); say(`${plural(list.length, 'item')} restored.`); }),
  emptyTrash() {
    confirmSheet('Empty the trash?', 'Every photo and video in it is erased from the drive. This can’t be undone.', 'Empty Trash', async () => { await lib.api('POST', '/trash/empty'); selection.clear(); await gal.reload(); });
  },
  restoreAll: () => actions.run(async () => { await lib.api('POST', '/trash/restore'); selection.clear(); await gal.reload(); say('Everything in the trash was restored.'); }),
  async save(list) {
    await actions.run(async () => {
      const items = [];
      for (const a of list) items.push({ id: a.id, name: a.name || (await lib.get(`/assets/${a.id}`)).originalFileName });
      const n = await pd.call('gallery:save', items);
      if (n) { say(`${plural(n, 'original')} saved.`); if (!viewer) selection.clear(); }
    });
  },
  async addToAlbum(list) {
    const albums = await actions.run(() => lib.get('/albums')); if (!albums) return;
    modal((b, close) => {
      const err = h('div', { class: 'err' }), rows = h('div', { class: 'choices scroll' });
      const find = h('input', { placeholder: 'Find an album, or name a new one', 'aria-label': 'Album name' });
      const finish = (name) => { close(); if (!viewer) selection.clear(); say(`Added to ${name}.`); gal.albumsChanged(); };
      const add = async (al) => { try { await lib.api('PUT', `/albums/${al.id}/assets`, { ids: ids(list) }); finish(al.albumName); } catch (e) { err.textContent = e.message; } };
      const make = async () => { const name = find.value.trim() || 'New Album'; try { await lib.api('POST', '/albums', { albumName: name, assetIds: ids(list) }); finish(name); } catch (e) { err.textContent = e.message; } };
      const draw = () => {
        const q = find.value.trim().toLowerCase();
        rows.replaceChildren(h('button', { class: 'choice', onclick: (e) => withBusy(e.currentTarget, make) }, h('span', { class: 'cover new' }, icon('plus')), h('div', {}, h('div', { class: 'name' }, q ? `New album “${find.value.trim()}”` : 'New Album'))),
          ...sortAlbums(albums).filter((a) => a.albumName.toLowerCase().includes(q)).map((al) => h('button', { class: 'choice', onclick: (e) => withBusy(e.currentTarget, () => add(al)) }, coverOf(al), h('div', {}, h('div', { class: 'name' }, al.albumName || 'Untitled'), h('div', { class: 'muted' }, plural(al.assetCount, 'item'))))));
      };
      find.addEventListener('input', draw); find.addEventListener('keydown', (e) => { if (e.key === 'Enter') rows.children[find.value.trim() && rows.children.length === 2 ? 1 : 0].click(); });
      draw(); b.append(h('h3', {}, `Add ${plural(list.length, 'Item')} to an Album`), find, rows, err, h('div', { class: 'actions' }, h('button', { onclick: close }, 'Cancel')));
    });
  },
  removeFromAlbum: (list) => actions.run(async () => {
    const { id } = gal.page; await lib.api('DELETE', `/albums/${id}/assets`, { ids: ids(list) }); actions.gone(list);
    say(`${plural(list.length, 'item')} taken out of the album.`, { label: 'Undo', fn: () => actions.run(async () => { await lib.api('PUT', `/albums/${id}/assets`, { ids: ids(list) }); await gal.reload(); }) });
  }),
  setCover: (a) => actions.run(async () => { await lib.api('PATCH', `/albums/${gal.page.id}`, { albumThumbnailAssetId: a.id }); say('This is now the album’s cover.'); gal.albumsChanged(); }),
  setFace: (a) => actions.run(async () => { await lib.api('PATCH', `/people/${gal.page.id}`, { featureFaceAssetId: a.id }); say('This is now the person’s picture.'); }),
  stack: (list) => actions.run(async () => { await lib.api('POST', '/stacks', { assetIds: ids(list) }); selection.clear(); await gal.reload(true); say(`${plural(list.length, 'photo')} stacked into one.`); }),
  unstack: (a) => actions.run(async () => { await lib.api('DELETE', `/stacks/${a.stack.id}`); viewer?.close(true); await gal.reload(true); }),
  editDate(list, d) {
    modal((b, close) => {
      // the same wall-clock time as shown, in the photo's own time zone
      const zone = d?.exifInfo?.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
      const when = h('input', { type: 'datetime-local', step: '1', value: new Date(list[0].time).toISOString().slice(0, 19) }), err = h('div', { class: 'err' });
      b.append(h('h3', {}, 'Change Date and Time'), h('label', {}, list.length > 1 ? `For all ${list.length} items` : 'Taken on', when), err,
        h('div', { class: 'actions' }, h('button', { onclick: close }, 'Cancel'), h('button', { class: 'primary', onclick: (e) => withBusy(e.currentTarget, async () => {
          if (!when.value) return;
          try {
            await lib.api('PATCH', '/assets', { ids: ids(list), dateTimeOriginal: isoIn(when.value, zone), timeZone: zone });
            close(); viewer?.close(true); selection.clear(); say('Date changed.'); setTimeout(() => gal.reload(true), 1500);
          } catch (x) { err.textContent = x.message; }
        }) }, 'Change')));
    });
  },
  editPlace(list) {
    modal((b, close) => {
      const find = h('input', { placeholder: 'City or town' }), rows = h('div', { class: 'choices scroll' }), err = h('div', { class: 'err' }); let timer;
      const put = async (p) => { try { await lib.api('PATCH', '/assets', { ids: ids(list), latitude: p.latitude, longitude: p.longitude }); close(); say(`Place set to ${p.name}.`); selection.clear(); setTimeout(() => { gal.reload(true); if (viewer) viewer.drawInfo(); }, 1500); } catch (e) { err.textContent = e.message; } };
      find.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(async () => {
        const q = find.value.trim(); if (!q) return rows.replaceChildren();
        const found = await lib.get('/search/places', { name: q }).catch((e) => { err.textContent = e.message; return []; });
        rows.replaceChildren(...found.slice(0, 20).map((p) => h('button', { class: 'choice', onclick: (e) => withBusy(e.currentTarget, () => put(p)) }, icon('pin'), h('div', {}, h('div', { class: 'name' }, p.name), h('div', { class: 'muted' }, [p.admin2name, p.admin1name].filter(Boolean).join(', '))))));
      }, 250); });
      b.append(h('h3', {}, 'Set the Place'), find, rows, err, h('div', { class: 'actions' }, h('button', { onclick: close }, 'Cancel')));
    });
  },
  inImmich(a) { viewer?.close(true); go({ page: 'immich', at: `/photos/${a.id}`, title: 'Edit and Share', from: true }); },

  /** The menu for one or more photos, fitting the page they are on. */
  menu(list, { single = list.length === 1 } = {}) {
    const a = list[0], page = gal.page?.page, all = (k) => list.every((x) => x[k]);
    if (page === 'trash') return [['again', 'Restore', () => actions.restore(list)], ['tray', 'Save Original…', () => actions.save(list)], null, ['trash', 'Delete for Good…', () => actions.forever(list), 'danger']];
    const pics = list.filter((x) => !x.video);
    return [
      viewer ? undefined : ['check', selection.has(a.id) ? 'Deselect' : 'Select', () => selection.set([a], !selection.has(a.id))],
      [all('favorite') ? 'heartFull' : 'heart', all('favorite') ? 'Remove from Favorites' : 'Favorite', () => actions.favorite(list)],
      ['albumAdd', 'Add to Album…', () => actions.addToAlbum(list)],
      page === 'album' ? ['minus', 'Take Out of This Album', () => actions.removeFromAlbum(list)] : undefined,
      page === 'album' && single ? ['photo', 'Use as Album Cover', () => actions.setCover(a)] : undefined,
      page === 'person' && single ? ['person', 'Use as This Person’s Picture', () => actions.setFace(a)] : undefined, null,
      ['tray', single ? 'Save Original…' : 'Save Originals…', () => actions.save(list)],
      single ? ['sliders', 'Edit, Crop or Share…', () => actions.inImmich(a)] : undefined, null,
      ['calendar', 'Change Date…', async () => actions.editDate(list, single ? await lib.get(`/assets/${a.id}`).catch(() => null) : null)],
      ['pin', 'Set Place…', () => actions.editPlace(list)],
      !single && pics.length > 1 ? ['stack', 'Stack into One', () => actions.stack(list)] : undefined,
      single && a.stack ? ['stack', 'Unstack', () => actions.unstack(a)] : undefined, null,
      page === 'archive' ? ['photo', 'Move Back to Photos', () => actions.visibility(list, 'timeline')] : ['archive', 'Archive', () => actions.visibility(list, 'archive')],
      ['lock', 'Move to Locked Folder', () => actions.visibility(list, 'locked')], null,
      ['trash', 'Delete', () => actions.trash(list), 'danger'],
    ];
  },
};

/** '2026-05-01T10:00:00' in a time zone, as the moment it was (with its offset). */
function isoIn(local, zone) {
  const guess = Date.parse(`${local}Z`);
  const off = (t) => { try { const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(t).map((x) => [x.type, Number(x.value)])); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - t; } catch { return 0; } };
  const o = off(guess - off(guess)), m = Math.abs(Math.round(o / 60000)), two = (n) => String(n).padStart(2, '0');
  return `${local}${o < 0 ? '-' : '+'}${two(Math.floor(m / 60))}:${two(m % 60)}`;
}
const sortAlbums = (list) => [...list].sort((a, b) => Number(b.isPinned) - Number(a.isPinned) || (b.endDate || b.updatedAt).localeCompare(a.endDate || a.updatedAt));
const coverOf = (al) => h('span', { class: 'cover' }, al.albumThumbnailAssetId ? h('img', { src: lib.thumb(al.albumThumbnailAssetId), alt: '', loading: 'lazy' }) : icon('album'));
/* global toast */
