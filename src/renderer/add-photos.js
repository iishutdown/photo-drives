/* global pd, icon, h, svg, modal, toast, state, gal, say, plural, viewer, selection, lib, searching, withBusy, phoneUploads, fmtBytes, ICON_NETWORK, FREEBOX_OFF, loginFields */
'use strict';
// "Add Photos": one question at a time. Where from, which folder or photos, and then a last look before they are added.
// Folders whose new photos are added by themselves are here too, also the older "phone uploads" folder of a drive.

const addNow = () => pd.call('add:now');
const openAlbum = () => (gal.page?.page === 'album' ? gal.page.id : null);

function addPhotos() { modal((b, close) => { whereFrom(b, close); }); }

/** Fills the sheet with the next question. */
function sheetStep(b, title, wide, ...kids) {
  if (b.onclose) b.onclose();
  b.onclose = () => b.classList.remove('wide');
  b.classList.toggle('wide', !!wide);
  b.replaceChildren(h('h3', {}, title), ...kids.filter(Boolean));
  (b.querySelector('input') || b.querySelector('button'))?.focus({ preventScroll: true });
}
/** Does something when the sheet closes or goes on to the next question. */
function onLeave(b, fn) { const before = b.onclose; b.onclose = () => { before?.(); fn(); }; }
const placeRow = (sym, color, name, sub, onclick, ...more) => h('button', { class: 'choice', onclick }, h('div', { class: `tileic ${color}` }, icon(sym)),
  h('div', {}, h('div', { class: 'name' }, name), sub ? h('div', { class: 'muted' }, sub) : null), ...more, icon('forward'));
const sheetActions = (...kids) => h('div', { class: 'actions' }, ...kids);
const gap = () => h('div', { class: 'spacer' });
const backButton = (fn) => h('button', { onclick: fn }, 'Back');

// ---------- 1. where from ----------
async function whereFrom(b, close) {
  const foot = h('div', { class: 'addfoot' });
  sheetStep(b, 'Where are your photos?', false, h('div', { class: 'choices' },
    placeRow('computer', 'blue', 'Your Computer', 'Folders, photos and USB drives on this computer', () => browse(b, close, { id: 'computer', name: 'Your Computer' }, () => whereFrom(b, close))),
    placeRow('network', 'green', 'Storage on Your Network', 'A router drive, a NAS or another computer at home', () => onNetwork(b, close)),
    placeRow('globe', 'violet', 'Storage on the Internet', 'Connect to a server with its address and your login', () => onInternet(b, close))), foot);
  const draw = async () => {
    const [now, phone] = await Promise.all([addNow(), phoneFolder()]);
    if (!foot.isConnected) return;
    const on = now.automatic.filter((w) => w.on).length + (phone ? 1 : 0), last = Math.max(0, ...now.automatic.map((w) => w.last?.at || 0));
    foot.replaceChildren(now.state.running
      ? h('div', { class: 'addline' }, h('span', { class: 'spinner' }), h('div', {}, `Adding ${Math.min(now.state.done + 1, now.state.total).toLocaleString('en')} of ${now.state.total.toLocaleString('en')}`), h('button', { class: 'small', onclick: () => pd.call('add:stop') }, 'Stop')) : '',
    h('div', { class: 'addline' }, icon('again'), h('div', {}, h('div', {}, 'Added automatically'),
      h('div', { class: 'sub' }, on ? `${plural(on, 'folder')}${last ? `, last new photos ${ago(last)}` : ''}` : 'No folders yet')),
    h('button', { class: 'small', onclick: () => automaticFolders(b, close) }, 'Manage')));
  };
  addListeners.add(draw); onLeave(b, () => addListeners.delete(draw));
  await draw().catch((e) => toast(e.message));
}
const addListeners = new Set();
function ago(t) {
  const d = new Date(t), days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / 86400000), time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return days === 0 ? `today at ${time}` : days === 1 ? `yesterday at ${time}` : `on ${d.toLocaleDateString([], { day: 'numeric', month: 'long' })}`;
}

// ---------- on the network ----------
function onNetwork(b, close) {
  const list = h('div', { class: 'choices scroll' }), err = h('div', { class: 'err' });
  const back = () => onNetwork(b, close);
  const go = (host, name) => connectNetwork(b, close, host, name, back);
  const search = async () => {
    err.textContent = '';
    list.replaceChildren(searching(ICON_NETWORK, 'Looking for storage on your network…'));
    let found = [];
    try { found = await pd.call('net:discover'); } catch (e) { err.textContent = e.message; }
    if (!list.isConnected) return;
    list.replaceChildren(...found.map((s) => placeRow('network', 'green', s.name, s.sharing ? (s.name === s.host ? '' : s.host) : 'File sharing is turned off', () => (s.sharing ? go(s.host, s.name) : (err.textContent = FREEBOX_OFF)))),
      found.length ? '' : h('div', { class: 'muted' }, 'Nothing that shares files was found.'),
      h('div', { class: 'row' }, h('span', { class: 'sub' }, 'Everything that shares files on your network shows up here.'), gap(), h('button', { class: 'small ghost', onclick: search }, icon('again'), 'Search Again')));
  };
  const address = h('input', { placeholder: '192.168.1.20', spellcheck: 'false' });
  const typed = () => { if (address.value.trim()) go(address.value.trim(), ''); else address.focus(); };
  address.addEventListener('keydown', (e) => { if (e.key === 'Enter') typed(); });
  const own = h('div', { class: 'typed hidden' }, h('label', {}, 'Its address', address), h('button', { class: 'primary', onclick: typed }, 'Connect'));
  sheetStep(b, 'Storage on Your Network', false, list, own, err,
    sheetActions(h('button', { class: 'ghost', onclick: (e) => { own.classList.remove('hidden'); e.currentTarget.classList.add('hidden'); address.focus(); } }, 'Not in the list?'), gap(), backButton(() => whereFrom(b, close))));
  search();
}

/** Tries it as a guest or with the sign-in that worked before, and asks for one only if it is needed. */
function connectNetwork(b, close, host, name, back) {
  const status = h('div', {}), err = h('div', { class: 'err' }), login = loginFields('');
  const go = h('button', { class: 'primary' }, 'Connect');
  const connect = async () => {
    go.disabled = true; err.textContent = '';
    const wait = h('span', {}, 'Connecting…'); helperText = wait;
    status.replaceChildren(searching(ICON_NETWORK, wait));
    try {
      const p = await pd.call('add:connect', 'smb', { address: host, name, user: login.name.value, password: login.pass.value });
      if (status.isConnected) return browse(b, close, p, back);
    } catch (e) { status.replaceChildren(); err.textContent = e.message; if (e.code === 'AUTH') login.show(); }
    go.disabled = false;
  };
  go.onclick = connect;
  for (const i of [login.name, login.pass]) i.addEventListener('keydown', (e) => { if (e.key === 'Enter') connect(); });
  sheetStep(b, name || host, false, status, login.box, err, sheetActions(backButton(back), go));
  connect();
}
let helperText = null; // where to say that the helper is being downloaded
pd.on('helper', (m) => { if (helperText?.isConnected) helperText.textContent = m; });

// ---------- on the internet ----------
async function onInternet(b, close) {
  const { saved } = await addNow();
  if (!saved.length) return connectInternet(b, close, () => whereFrom(b, close));
  const again = () => onInternet(b, close);
  const err = h('div', { class: 'err' });
  sheetStep(b, 'Storage on the Internet', false, h('div', { class: 'choices scroll' },
    saved.map((p) => h('div', { class: 'withx' }, placeRow('globe', 'violet', p.name, p.address.replace(/^https:\/\/|\/remote\.php\/.*$/g, ''), () => browse(b, close, p, again)),
      h('button', { class: 'ghost round flat', title: `Forget ${p.name}`, 'aria-label': `Forget ${p.name}`, onclick: () => pd.call('add:forget', p.id).then(again, (e) => { err.textContent = e.message; }) }, icon('close')))),
    placeRow('plus', 'grey', 'Another Storage', 'Connect to one you have not used here yet', () => connectInternet(b, close, again))), err,
  sheetActions(backButton(() => whereFrom(b, close))));
}

const INTERNET = {
  webdav: { label: 'Nextcloud or WebDAV', address: ['Address', 'https://cloud.example.com'], user: 'User name', password: 'Password' },
  sftp: { label: 'SFTP server', address: ['Address', 'files.example.com'], user: 'User name', password: 'Password' },
  s3: { label: 'S3 storage', address: ['Address', 'https://s3.example.com'], user: 'Access key', password: 'Secret key', extra: [['bucket', 'Bucket (leave empty to see all)'], ['region', 'Region (if it has one)']] },
};
function connectInternet(b, close, back) {
  let kind = 'webdav';
  const kept = {}; // what was typed stays when another kind is chosen
  const chips = h('div', { class: 'chips', role: 'radiogroup', 'aria-label': 'Kind of storage' }), form = h('div', { class: 'form' }), err = h('div', { class: 'err' });
  const go = h('button', { class: 'primary' }, 'Connect');
  const connect = () => withBusy(go, async () => {
    err.textContent = ''; helperText = err;
    try {
      const p = await pd.call('add:connect', kind, { ...kept });
      if (form.isConnected) browse(b, close, p, () => onInternet(b, close));
    } catch (e) { err.textContent = e.message; }
  });
  go.onclick = connect;
  const field = (key, label, hint = '', type = 'text') => {
    const i = h('input', { type, value: kept[key] || '', placeholder: hint, spellcheck: 'false', autocomplete: 'off' });
    i.addEventListener('input', () => { kept[key] = i.value; });
    i.addEventListener('keydown', (e) => { if (e.key === 'Enter') connect(); });
    return h('label', {}, label, i);
  };
  const draw = () => {
    const k = INTERNET[kind];
    chips.replaceChildren(...Object.entries(INTERNET).map(([id, x]) => h('button', { class: `small${id === kind ? ' on' : ''}`, role: 'radio', 'aria-checked': String(id === kind), onclick: () => { kind = id; err.textContent = ''; draw(); } }, x.label)));
    form.replaceChildren(field('address', ...k.address), h('div', { class: 'twofields' }, field('user', k.user), field('password', k.password, '', 'password')),
      k.extra ? h('div', { class: 'twofields' }, ...k.extra.map((x) => field(...x))) : '', field('name', 'Name it, so you recognise it next time', 'My storage'));
  };
  draw();
  sheetStep(b, 'Storage on the Internet', false, chips, form, err, sheetActions(backButton(back), gap(), go));
}

// ---------- 2. what ----------
const ICON_FOLDER = '<svg class="folderpic" viewBox="0 0 60 46" aria-hidden="true"><path d="M3 9a6 6 0 0 1 6-6h12l6 6h24a6 6 0 0 1 6 6v22a6 6 0 0 1-6 6H9a6 6 0 0 1-6-6z" fill="#4da3f5"/><path d="M3 17h54v20a6 6 0 0 1-6 6H9a6 6 0 0 1-6-6z" fill="#7cc0fb"/></svg>';
const isVideoName = (n) => /\.(mp4|mov|m4v|avi|mkv|webm|3gpp?|mts|m2ts|mpe?g|wmv)$/i.test(n);
const SHOW_AT_ONCE = 300;

function browse(b, close, place, back, trail = [{ path: '', name: place.name }]) {
  const here = trail[trail.length - 1], top = trail.length === 1;
  const picked = new Map(); // path -> entry
  let entries = [], last = null;
  const files = h('div', { class: 'files', role: 'listbox', 'aria-multiselectable': 'true', 'aria-label': here.name });
  const box = h('div', { class: 'filebox' }, h('div', { class: 'row' }, h('span', { class: 'spinner' }), h('span', { class: 'muted' }, 'Opening…')));
  const err = h('div', { class: 'err' }), hint = h('div', { class: 'sub' });
  const next = h('button', { class: 'primary', disabled: true }, 'Next');
  const goTo = (t) => browse(b, close, place, back, t);
  const chosen = () => (picked.size ? [...picked.values()] : [{ path: here.path, name: here.name, dir: true }]);
  next.onclick = () => lastLook(b, close, place, chosen(), () => goTo(trail));

  const update = () => {
    for (const el of files.children) { const on = picked.has(el.dataset.path); el.classList.toggle('on', on); el.setAttribute('aria-selected', String(on)); }
    const dirs = [...picked.values()].filter((e) => e.dir).length, single = picked.size - dirs;
    hint.textContent = picked.size ? `${[dirs && plural(dirs, 'folder'), single && plural(single, 'photo or video', 'photos and videos')].filter(Boolean).join(' and ')} chosen.${dirs ? ' Everything inside is added, also from the folders in it.' : ''}`
      : 'Click to choose folders, or single photos and videos. Open a folder to look inside.';
    next.disabled = !picked.size && (top || !entries.length);
    next.textContent = picked.size || top ? 'Next' : 'Take This Whole Folder';
  };
  const toggle = (e, range) => {
    if (range && last) { const at = [entries.indexOf(last), entries.indexOf(e)].sort((x, y) => x - y); for (const x of entries.slice(at[0], at[1] + 1)) picked.set(x.path, x); }
    else if (!picked.delete(e.path)) picked.set(e.path, e);
    last = e; update();
  };
  const open = (e) => goTo([...trail, { path: e.path, name: e.name }]);

  // small pictures are only fetched for what is on screen, a few at a time
  const queue = [];
  let busy = 0;
  const work = async () => {
    if (busy >= 4 || !queue.length || !files.isConnected) return;
    busy++;
    const { e, pic } = queue.shift();
    const t = await pd.call('add:thumb', place.id, e.path, e.size).catch(() => null);
    if (t) pic.replaceChildren(h('img', { src: t.src, alt: '', style: t.turn ? `transform: rotate(${t.turn}deg)` : null }));
    busy--; work();
  };
  const seen = new IntersectionObserver((list) => { for (const x of list) if (x.isIntersecting) { seen.unobserve(x.target); queue.push(x.target.wanted); work(); } }, { root: box, rootMargin: '150px' });
  const tile = (e) => {
    const pic = h('div', { class: 'pic' }, e.dir ? svg(ICON_FOLDER) : icon(isVideoName(e.name) ? 'video' : 'photo'));
    const el = h('div', { class: 'file', role: 'option', tabindex: '0', 'data-path': e.path, title: e.name, onclick: (ev) => toggle(e, ev.shiftKey), ondblclick: () => { if (e.dir) open(e); },
      onkeydown: (ev) => { if (ev.target !== el) return; if (ev.key === ' ') { ev.preventDefault(); toggle(e, ev.shiftKey); } if (ev.key === 'Enter') { if (e.dir) open(e); else toggle(e); } } },
    pic, h('div', { class: 'tick' }, icon('check')), h('div', { class: 'fname' }, e.name), e.dir ? h('button', { class: 'ghost small', onclick: (ev) => { ev.stopPropagation(); open(e); } }, 'Open') : null);
    if (!e.dir) { el.wanted = { e, pic }; seen.observe(el); }
    return el;
  };
  const more = (from) => {
    files.append(...entries.slice(from, from + SHOW_AT_ONCE).map(tile)); update();
    if (from + SHOW_AT_ONCE < entries.length) { const btn = h('button', { onclick: () => { btn.remove(); more(from + SHOW_AT_ONCE); } }, `Show More (${(entries.length - from - SHOW_AT_ONCE).toLocaleString('en')})`); box.append(btn); }
  };

  const crumbs = h('div', { class: 'crumbs' }, trail.map((t, i) => [i ? icon('forward') : null, i === trail.length - 1 ? h('b', {}, t.name) : h('button', { class: 'ghost small', onclick: () => goTo(trail.slice(0, i + 1)) }, t.name)]));
  sheetStep(b, 'What do you want to add?', true, crumbs, box, err, hint, sheetActions(backButton(() => (top ? back() : goTo(trail.slice(0, -1)))), gap(), next));
  onLeave(b, () => seen.disconnect());
  update();
  pd.call('add:list', place.id, here.path).then((r) => {
    if (!box.isConnected) return;
    entries = r.entries;
    box.replaceChildren(entries.length ? files : h('div', { class: 'muted' }, r.library ? 'This folder is a photo library that Immich looks after. Its photos can\'t be added again.' : 'No folders, photos or videos in here.'));
    more(0);
  }, (e) => {
    if (!box.isConnected) return;
    box.replaceChildren(); err.textContent = e.message;
    if (e.code === 'AUTH' && place.id.startsWith('smb:')) signInAgain(b, close, place, () => goTo(trail), () => (top ? back() : goTo(trail.slice(0, -1))));
  });
}

/** One shared drive of a server wants a user name although the server itself did not. */
function signInAgain(b, close, place, done, back) {
  const login = loginFields(''), err = h('div', { class: 'err' }), go = h('button', { class: 'primary' }, 'Sign In');
  const sign = () => withBusy(go, async () => {
    err.textContent = '';
    try { await pd.call('add:connect', 'smb', { address: place.id.slice(4), name: place.name, user: login.name.value, password: login.pass.value }); done(); } catch (e) { err.textContent = e.message; }
  });
  go.onclick = sign;
  for (const i of [login.name, login.pass]) i.addEventListener('keydown', (e) => { if (e.key === 'Enter') sign(); });
  sheetStep(b, `Sign In to ${place.name}`, false, h('p', { class: 'muted', style: 'margin:0' }, 'This folder asks for a user name and password.'), login.box, err, sheetActions(backButton(back), go));
  login.show();
}

// ---------- 3. a last look ----------
function lastLook(b, close, place, picked, back) {
  const name = picked.length === 1 ? `“${picked[0].name}”` : null, folders = picked.some((p) => p.dir);
  const count = (n, one, many) => h('div', {}, h('b', {}, n.toLocaleString('en')), n === 1 ? one : many);
  const nums = h('div', { class: 'nums' }), rest = h('div', { class: 'form' }), err = h('div', { class: 'err' });
  const show = (s) => nums.replaceChildren(count(s.photos, 'photo', 'photos'), count(s.videos, 'video', 'videos'), ...(folders ? [count(s.folders, 'folder inside', 'folders inside')] : []));
  const go = h('button', { class: 'primary', disabled: true }, 'Looking…');
  sheetStep(b, `Looking in ${name || plural(picked.length, 'item')}…`, false, nums, rest, err, sheetActions(backButton(back), gap(), go));
  show({ photos: 0, videos: 0, folders: 0 });
  scanListener = show;
  onLeave(b, () => { scanListener = null; pd.call('add:stopScan'); });
  const option = (title, text) => {
    const s = h('button', { class: 'switch', role: 'switch', 'aria-checked': 'false', 'aria-label': title, onclick: () => s.setAttribute('aria-checked', String(s.getAttribute('aria-checked') !== 'true')) });
    return { on: () => s.getAttribute('aria-checked') === 'true', el: h('div', { class: 'opt' }, h('div', {}, h('div', { class: 'name' }, title), h('div', { class: 'sub' }, text)), s) };
  };
  pd.call('add:scan', place.id, picked).then((s) => {
    if (!nums.isConnected) return;
    show(s);
    const total = s.photos + s.videos, notes = [];
    if (total) notes.push(`${fmtBytes(s.bytes)}. Anything that is already in your library is skipped.`);
    if (s.unreadable) notes.push(`${plural(s.unreadable, 'folder')} could not be opened and ${s.unreadable === 1 ? 'is' : 'are'} left out.`);
    if (s.libraries) notes.push(`${s.libraries === 1 ? 'A folder that belongs' : `${s.libraries} folders that belong`} to a photo library ${s.libraries === 1 ? 'is' : 'are'} left out.`);
    b.querySelector('h3').textContent = total ? `Ready to add ${name || plural(total, 'item')}` : 'Nothing to add';
    const keep = option(picked.length === 1 ? 'Keep adding new photos from this folder' : 'Keep adding new photos from these folders', 'Anything that lands there later is added by itself, while this app is open.');
    const remove = option('Delete the originals after copying', 'Moves the photos instead of copying them. Each original is deleted for good, but only once its copy in your library has been checked.');
    const pics = h('div', { class: 'samples' });
    Promise.all(s.samples.map((p) => pd.call('add:thumb', place.id, p.path, p.size).catch(() => null))).then((list) => pics.append(...list.filter(Boolean).map((t) => h('div', {}, h('img', { src: t.src, alt: '', style: t.turn ? `transform: rotate(${t.turn}deg) scale(1.4)` : null })))));
    rest.replaceChildren(s.samples.length ? pics : '', h('div', { class: 'sub' }, notes.join(' ') || 'There are no photos or videos in there.'), folders && !s.libraries ? keep.el : '', total ? remove.el : '');
    const label = () => { go.textContent = total ? `${remove.on() ? 'Move' : 'Add'} ${plural(total, 'Item')}` : 'Add'; };
    label(); go.disabled = !total;
    remove.el.querySelector('.switch').addEventListener('click', label);
    if (!total && folders && !s.libraries) { go.textContent = 'Keep an Eye on It'; keep.el.querySelector('.switch').addEventListener('click', () => { go.disabled = !keep.on(); }); }
    go.onclick = () => withBusy(go, async () => {
      err.textContent = '';
      try { await pd.call('add:start', s.id, { keep: keep.on(), remove: remove.on(), album: openAlbum() }); close(); } catch (e) { err.textContent = e.message; }
    });
    go.focus({ preventScroll: true });
  }, (e) => { if (nums.isConnected) { err.textContent = e.message; go.textContent = 'Add'; b.querySelector('h3').textContent = 'That did not work'; } });
}
let scanListener = null;
pd.on('adding-scan', (s) => scanListener?.(s));

async function dropPhotos(paths) {
  try { await pd.call('add:drop', paths, openAlbum()); } catch (e) { toast(e.message, 8000); }
}

// ---------- while they are added ----------
pd.on('adding', (s) => {
  for (const fn of addListeners) fn().catch(() => undefined);
  if (!s.running) return;
  const t = document.getElementById('toast'), text = `Adding ${Math.min(s.done + 1, s.total).toLocaleString('en')} of ${s.total.toLocaleString('en')}${s.name ? `: ${s.name}` : ''}`;
  if (t.dataset.adding && t.contains(addToast) && !t.classList.contains('hidden')) { addToast.textContent = text; return; } // the button stays, so it can be clicked
  addToast = h('span', { class: 'addtext' }, text); t.dataset.adding = '1';
  t.replaceChildren(addToast, h('button', { class: 'ghost small', onclick: () => pd.call('add:stop') }, 'Stop'));
  clearTimeout(toast.t); t.classList.remove('hidden');
});
let addToast = null;
pd.on('added', (r) => {
  const here = gal.open && state.drive?.id === r.driveId && state.current?.id === r.userId;
  if (!r.quiet || here) toast(r.text, r.problems ? 12000 : 5000);
  if (here && r.count) for (const wait of [1000, 4000, 12000]) setTimeout(() => { if (gal.open && !viewer && !selection.size) gal.reload(true); }, wait); // pictures appear as Immich makes them
});
pd.on('automatic', () => { for (const fn of addListeners) fn().catch(() => undefined); });

// ---------- added automatically ----------
/** The folder on the drive itself that is emptied into a profile (see uploads.js), if one was chosen. */
async function phoneFolder() {
  const o = await pd.call('uploads:list', state.drive.id).catch(() => null);
  return o?.folder ? { folder: o.folder, counts: o.counts } : null;
}
const turnedOff = new Map(); // drive id -> the phone folder that was just switched off, to be able to switch it on again

function automaticFolders(b, close) {
  const list = h('div', { class: 'choices scroll' }), err = h('div', { class: 'err' });
  const flip = (on, name, fn) => h('button', { class: 'switch', role: 'switch', 'aria-checked': String(on), 'aria-label': name, onclick: async (e) => { const s = e.currentTarget; s.disabled = true; err.textContent = ''; try { await fn(!on); await draw(); } catch (x) { s.disabled = false; err.textContent = x.message; } } });
  const row = (sym, color, name, where, note, bad, see, sw) => h('div', { class: 'opt' }, h('div', { class: `tileic ${color}` }, icon(sym)),
    h('div', {}, h('div', { class: 'name' }, name), h('div', { class: 'sub' }, where), note ? h('div', { class: `sub ${bad ? 'bad' : 'good'}` }, note) : null), h('button', { class: 'small', onclick: see }, 'See List'), sw);
  const draw = async () => {
    const [{ automatic }, phone] = await Promise.all([addNow(), phoneFolder()]);
    if (!list.isConnected) return;
    const drive = state.drive.id, off = turnedOff.get(drive);
    list.replaceChildren(
      phone || off ? row('phone', 'green', (phone || off).folder, `On ${state.drive.name}, emptied into the library`, phone?.counts.done ? `${plural(phone.counts.done, 'item')} moved so far` : '', false, phoneUploads,
        flip(!!phone, (phone || off).folder, async (on) => {
          if (on) { await pd.call('uploads:set', drive, off); turnedOff.delete(drive); return; }
          const { current } = await pd.call('uploads:options', drive); await pd.call('uploads:set', drive, null); turnedOff.set(drive, current);
        })) : '',
      ...automatic.map((w) => row('folder', w.place === 'computer' ? 'blue' : w.place.startsWith('smb:') ? 'green' : 'violet', w.name, `${w.where}${w.remove ? ', originals deleted after copying' : ''}`,
        w.last?.note || (w.last?.at && w.last.added ? `${w.last.added.toLocaleString('en')} added ${ago(w.last.at)}` : ''), w.last?.ok === false, () => watchedList(b, close, w), flip(w.on, w.name, (on) => pd.call('auto:set', w.id, on)))));
    if (!list.childNodes.length || (!phone && !off && !automatic.length)) list.replaceChildren(h('div', { class: 'muted' }, 'No folders yet. Choose one, and switch on “Keep adding new photos from this folder” before you add it.'));
  };
  sheetStep(b, 'Added Automatically', true, h('p', { class: 'muted', style: 'margin:0' }, 'New photos and videos in these folders go to your library by themselves while the app is open.'), list, err,
    sheetActions(h('button', { class: 'ghost', onclick: () => whereFrom(b, close) }, icon('plus'), 'Add a Folder'), gap(), h('button', { class: 'primary', onclick: close }, 'Done')));
  addListeners.add(draw); onLeave(b, () => addListeners.delete(draw));
  draw().catch((e) => { err.textContent = e.message; });
}

async function watchedList(b, close, w) {
  const back = () => automaticFolders(b, close), err = h('div', { class: 'err' });
  const items = await pd.call('auto:recent', w.id).catch(() => []);
  sheetStep(b, w.name, true, h('div', { class: 'sub' }, `${w.where}. The last ones that were added:`),
    items.length ? h('div', { class: 'uploads' }, items.map((i) => h('div', { class: 'upload ok' }, h('div', { class: 'upic' }, h('img', { src: lib.thumb(i.id), alt: '', loading: 'lazy' })), h('div', { class: 'uinfo' }, h('div', { class: 'uname', title: i.name }, i.name), h('div', { class: 'ustate' }, ago(i.at))), h('div', { class: 'uicon' }, icon('check')))))
      : h('div', { class: 'muted' }, 'Nothing yet.'), err,
    sheetActions(h('button', { class: 'danger', onclick: () => pd.call('auto:remove', w.id).then(back, (e) => { err.textContent = e.message; }) }, 'Stop Adding From Here'), gap(), backButton(back), h('button', { onclick: (e) => withBusy(e.currentTarget, async () => { await pd.call('auto:look'); back(); }) }, icon('again'), 'Look Now')));
}
