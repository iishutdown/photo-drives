/* global pd, icon, h, state, modal, withBusy, toast, openDrive, fmtBytes */
'use strict';
// "Phone uploads": choosing the folder that is moved into a profile, and showing how that goes (see main/importer.ts).
let importStatus = {}; // by drive id

/** A line about the phone uploads of a drive. It stays in place and follows the import by itself. */
function importLine(driveId) {
  return h('div', { class: 'import-line', 'data-drive': driveId, 'aria-live': 'polite', title: 'Show the list', onclick: (e) => { if (state.screen === 'profiles') { e.stopPropagation(); phoneUploads(); } } }, importStatus[driveId] || '');
}
function drawImportLines() {
  document.querySelectorAll('.import-line').forEach((el) => {
    const text = importStatus[el.dataset.drive] || '';
    if (el.textContent !== text) el.textContent = text;
  });
}
pd.on('imports', (s) => { importStatus = s; drawImportLines(); });
pd.on('imported', (text) => { if (!uploadListeners.size) toast(text, 10000); }); // the open list already shows it
pd.call('uploads:status').then((s) => { importStatus = s; drawImportLines(); });

function chooseUploads() {
  const drive = state.drive;
  modal((b, close) => {
    const err = h('div', { class: 'err' });
    const wait = h('div', { class: 'row' }, h('span', { class: 'spinner' }), h('span', { class: 'muted' }, 'Looking at the folders on the drive…'));
    b.append(h('h3', {}, 'Phone Uploads'),
      h('p', { class: 'muted', style: 'margin:0;line-height:1.5' }, 'Choose the folder your phone uploads to, for example with the Freebox app. Each time this drive is open, new photos and videos in it are moved into the profile you pick. A photo only leaves the folder once its copy in the library has been checked.'),
      wait, err, h('div', { class: 'actions' }, h('button', { onclick: close }, 'Cancel')));
    pd.call('uploads:options', drive.id).then(({ folders, current, profiles }) => {
      if (!wait.isConnected) return;
      const list = current && !folders.includes(current.folder) ? [current.folder, ...folders] : folders;
      const pick = (items, chosen, hint) => h('select', {}, h('option', { value: '', selected: !chosen }, hint),
        ...items.map(([v, l]) => h('option', { value: v, selected: v === chosen }, l)));
      const folder = pick(list.map((f) => [f, f]), current && current.folder, 'Choose a folder');
      const user = pick(profiles.map((p) => [p.id, p.name]), current && current.userId, 'Choose a profile');
      const set = (uploads, done) => (ev) => withBusy(ev.currentTarget, async () => {
        err.textContent = '';
        if (uploads && !(folder.value && user.value)) { err.textContent = 'Choose a folder and a profile.'; return; }
        try { await pd.call('uploads:set', drive.id, uploads && { folder: folder.value, userId: user.value }); close(); if (uploads) phoneUploads(); else toast(done); }
        catch (e) { err.textContent = e.message; }
      });
      wait.replaceWith(h('label', {}, 'Folder on the drive', folder), h('label', {}, 'Move its photos to', user));
      b.querySelector('.actions').append(
        current ? h('button', { onclick: set(null, 'Phone uploads are off. Nothing on the drive was changed.') }, 'Turn Off') : '',
        h('button', { class: 'primary', onclick: set(true) }, 'Save'));
    }).catch((e) => { wait.remove(); err.textContent = e.message; });
  });
}

// ---------- the list ----------
const UPLOAD_STATE = { // [text, look]
  found: ['Found, making sure it is complete', 'wait'],
  checking: ['Checking…', 'busy'], copying: ['Moving to your library…', 'busy'], verifying: ['Checking the copy…', 'busy'],
  moved: ['Moved to your library', 'ok'], duplicates: ['Already in your library, extra copy removed', 'ok'],
  unfinished: ['Not completely uploaded yet, stays in the folder', 'kept'],
  trashed: ['In your Immich trash, stays in the folder', 'kept'],
  different: ['The copy in your library is damaged, so this one stays in the folder', 'kept'],
  failed: ['Could not be moved, tried again later', 'kept'],
};
const LOOK_ICON = { wait: 'wait', ok: 'check', kept: 'notice' };
const uploadThumbs = new Map(); // photo id -> picture

const uploadListeners = new Set();
pd.on('upload-list', (id, list) => { for (const fn of uploadListeners) fn(id, list); });

async function updateUploadsButton() {
  const drive = state.drive;
  const list = await pd.call('uploads:list', drive.id).catch(() => null);
  document.getElementById('vb-uploads')?.classList.toggle('hidden', !list || !list.folder);
}

/** What the phone sent and how each one is doing, like the upload list of the Immich app. */
async function phoneUploads() {
  const drive = state.drive;
  let first;
  try { first = await pd.call('uploads:list', drive.id); } catch (e) { toast(e.message, 8000); return; }
  if (!first.folder) { chooseUploads(); return; }
  modal((b, close) => {
    const summary = h('div', { class: 'muted', 'aria-live': 'polite' });
    const fill = h('div', { class: 'fill' });
    const bar = h('div', { class: 'progress' }, fill);
    const box = h('div', { class: 'uploads' });
    const again = h('button', { onclick: () => pd.call('uploads:check', drive.id).catch((e) => toast(e.message)) }, 'Look Again');
    const clear = h('button', { class: 'small', title: 'Empties this list only. Your photos stay in your library.', onclick: () => pd.call('uploads:clear', drive.id).catch((e) => toast(e.message)) }, 'Clear History');
    const rows = new Map(); // key -> { el, pic, text, icon, state }
    let list = first, open = true, asking = false;

    const row = (i) => {
      const pic = h('div', { class: 'upic' }), text = h('div', { class: 'ustate' }), icon = h('div', { class: 'uicon' });
      const el = h('div', { class: 'upload' }, pic, h('div', { class: 'uinfo' }, h('div', { class: 'uname', title: i.name }, i.name.split('/').pop()), text), icon);
      return { el, pic, text, icon };
    };
    const draw = () => {
      const { waiting, done, kept } = list.counts;
      summary.textContent = !list.items.length ? (list.running ? 'Looking in the folder…' : 'No photos or videos in the folder right now.')
        : [waiting && `${waiting} to go`, `${done} moved`, kept && `${kept} left in the folder`].filter(Boolean).join(' · ');
      bar.style.display = list.running && waiting ? '' : 'none';
      fill.style.width = `${Math.round(100 * list.progress)}%`;
      again.disabled = list.running;
      clear.style.display = done ? '' : 'none';
      const seen = new Set();
      list.items.forEach((i, n) => {
        seen.add(i.key);
        let r = rows.get(i.key);
        if (!r) rows.set(i.key, r = row(i));
        if (r.state !== i.state) {
          r.state = i.state;
          const [text, look] = UPLOAD_STATE[i.state];
          r.text.textContent = `${text} · ${fmtBytes(i.size)}`;
          r.el.className = `upload ${look}`;
          r.icon.replaceChildren(look === 'busy' ? h('span', { class: 'spinner' }) : icon(LOOK_ICON[look]));
        }
        const src = i.id && uploadThumbs.get(i.id);
        if (src && !r.pic.firstChild) r.pic.append(h('img', { src, alt: '' }));
        if (box.children[n] !== r.el) box.insertBefore(r.el, box.children[n] || null);
      });
      for (const [k, r] of rows) if (!seen.has(k)) { r.el.remove(); rows.delete(k); }
      more.textContent = list.more ? `and ${list.more} more` : '';
    };
    // Immich needs a moment to make the small pictures, so ask again for the ones that are missing
    const tries = new Map();
    const pictures = async () => {
      if (asking) return;
      const ids = list.items.filter((i) => i.id && !uploadThumbs.has(i.id) && ['moved', 'duplicates'].includes(i.state) && (tries.get(i.id) || 0) < 20).slice(0, 40).map((i) => i.id);
      if (!ids.length) return;
      asking = true;
      ids.forEach((id) => tries.set(id, (tries.get(id) || 0) + 1));
      const got = await pd.call('uploads:thumbs', drive.id, ids).catch(() => ({}));
      for (const [id, src] of Object.entries(got)) uploadThumbs.set(id, src);
      asking = false;
      if (open) draw();
    };
    const more = h('div', { class: 'muted', style: 'font-size:13px' });
    const follow = (id, next) => {
      if (id !== drive.id) return;
      list = next; draw();
    };
    uploadListeners.add(follow);
    const timer = setInterval(pictures, 2000);
    b.classList.add('wide');
    b.onclose = () => { open = false; b.classList.remove('wide'); uploadListeners.delete(follow); clearInterval(timer); };
    b.append(h('h3', {}, 'Phone Uploads'), h('div', { class: 'muted', style: 'font-size:13px' }, `From "${first.folder}"`), h('div', { class: 'row usum' }, summary, h('div', { class: 'spacer' }), clear), bar, box, more,
      h('div', { class: 'actions' }, h('button', { class: 'ghost', onclick: chooseUploads }, 'Change Folder'), h('div', { class: 'spacer' }), again, h('button', { class: 'primary', onclick: close }, 'Close')));
    draw(); void pictures();
  });
}

// When the app starts, a drive with an uploads folder opens by itself, so the photos are moved without a click.
const startedByItself = new Set();
const startWindow = Date.now() + 60_000; // a drive that shows up later was just plugged in: leave that to the user
function openForUploads(cards) {
  for (const d of cards) if (d.status !== 'idle') startedByItself.add(d.fsUuid); // the user was first
  if (state.screen !== 'home' || Date.now() > startWindow) return;
  for (const d of cards) {
    if (!d.added || !d.known || !d.known.uploads || !d.mounted || d.status !== 'idle' || startedByItself.has(d.fsUuid)) continue;
    startedByItself.add(d.fsUuid);
    openDrive(d);
  }
}
