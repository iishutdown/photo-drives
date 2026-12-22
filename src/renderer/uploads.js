/* global pd, h, state, modal, withBusy, toast, openDrive */
'use strict';
// "Phone uploads": choosing the folder that is moved into a profile, and showing how that goes (see main/importer.ts).
let importStatus = {}; // by drive id

/** A line about the phone uploads of a drive. It stays in place and follows the import by itself. */
function importLine(driveId) {
  return h('div', { class: 'import-line', 'data-drive': driveId, 'aria-live': 'polite' }, importStatus[driveId] || '');
}
function drawImportLines() {
  document.querySelectorAll('.import-line').forEach((el) => {
    const text = importStatus[el.dataset.drive] || '';
    if (el.textContent !== text) el.textContent = text;
  });
}
pd.on('imports', (s) => { importStatus = s; drawImportLines(); });
pd.on('imported', (text) => toast(text, 10000));
pd.call('uploads:status').then((s) => { importStatus = s; drawImportLines(); });

function phoneUploads() {
  const drive = state.drive;
  modal((b, close) => {
    const err = h('div', { class: 'err' });
    const wait = h('div', { class: 'row' }, h('span', { class: 'spinner' }), h('span', { class: 'muted' }, 'Looking at the folders on the drive…'));
    b.append(h('h3', {}, 'Phone uploads'),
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
        try { await pd.call('uploads:set', drive.id, uploads && { folder: folder.value, userId: user.value }); close(); toast(done); }
        catch (e) { err.textContent = e.message; }
      });
      wait.replaceWith(h('label', {}, 'Folder on the drive', folder), h('label', {}, 'Move its photos to', user));
      b.querySelector('.actions').append(
        current ? h('button', { onclick: set(null, 'Phone uploads are off. Nothing on the drive was changed.') }, 'Turn off') : '',
        h('button', { class: 'primary', onclick: set(true, 'Looking for new uploads…') }, 'Save'));
    }).catch((e) => { wait.remove(); err.textContent = e.message; });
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
