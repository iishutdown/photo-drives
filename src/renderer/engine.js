/* global pd, h, svg, app, state, modal, toast, withBusy, renderHome, openDrive, ICON_LOGO */
'use strict';
// Windows only: the one-time setup of the part that runs Immich. On Linux it is always 'ready'.
let engineNow = 'ready';

const ENGINE_TEXT = {
  wsl: ['Set up Photo Drives', 'Photo Drives runs Immich in a small Linux that stays out of your way. Windows has to turn that feature on once. It will ask for your permission, then your PC has to restart.', 'Start setup'],
  restart: ['Restart your PC to continue', 'Windows is ready to run Linux after a restart. Photo Drives opens again by itself and finishes the setup. Save your work in other apps first.', 'Restart now'],
  engine: ['One more step', 'Photo Drives now downloads and installs what Immich needs. It takes a few minutes and about 1 GB. Immich itself is downloaded the first time you open a drive.', 'Finish setup'],
};

/** Replaces the home screen while something is left to set up. */
function renderEngineSetup() {
  state.screen = 'engine';
  const [title, text, button] = ENGINE_TEXT[engineNow];
  const line = h('p', { class: 'muted', id: 'engine-line', 'aria-live': 'polite' });
  const err = h('div', { class: 'err', style: 'max-width:520px' });
  const go = h('button', { class: 'primary', id: 'engine-go', onclick: () => withBusy(go, async () => {
    err.textContent = '';
    try {
      if (engineNow === 'restart') { await pd.call('engine:restart'); line.textContent = 'Restarting…'; return; }
      engineNow = await pd.call('engine:setup');
      if (engineNow === 'ready') { toast('Photo Drives is ready.'); renderHome(); } else renderEngineSetup();
    } catch (e) { line.textContent = ''; err.textContent = e.message; }
  }) }, button);
  app.replaceChildren(h('div', { class: 'page' },
    h('div', { class: 'topline' }, h('div', { class: 'brand' }, svg(ICON_LOGO), 'Photo Drives')),
    h('div', { class: 'empty enter' }, h('h1', {}, title), h('p', { style: 'max-width:520px' }, text), go, line, err)));
}

pd.on('engine-progress', (m) => { const l = document.getElementById('engine-line'); if (l) l.textContent = m; });
pd.call('engine:state').then((s) => { engineNow = s; if (s !== 'ready') renderEngineSetup(); });

// ---------- questions before a drive opens (see main/save.ts) ----------
const when = (iso) => (iso ? new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'an unknown date');

function askBeforeOpening(d, info) {
  const name = (d.known && d.known.name) || d.label;
  const say = {
    NOT_CLOSED: [`${name} was not closed on ${info.computer}`,
      `It was opened there on ${when(info.when)}. Anything changed there since the last save, like albums or new uploads, would be missing here. To keep it, open the drive on ${info.computer} and close it with Eject.`,
      [['drive', 'Open it anyway']]],
    CONFLICT: ['Which library do you want to keep?',
      `${name} was changed on ${info.computer || 'another computer'} (saved ${when(info.when)}), and this computer has its own changes too. They can't be combined. Your photo files stay on the drive either way, but albums, people and uploads recorded only in the other one won't show.`,
      [['local', 'Keep this computer\'s'], ['drive', `Use the one from ${info.computer || 'the drive'}`]]],
    OLD_BACKUP: ['Open this library from its backup?',
      `This drive was last used by an older Photo Drives on another computer. Its newest backup is from ${when(info.when)}, so later changes and profile PINs would be missing here. To bring everything, update Photo Drives on that computer, open the drive there and close it with Eject.`,
      [['drive', 'Open the backup']]],
  }[info.kind];
  modal((b, close) => {
    b.append(h('h3', {}, say[0]), h('p', { class: 'muted', style: 'margin:0;line-height:1.5' }, say[1]),
      h('div', { class: 'actions', style: 'flex-wrap:wrap' }, h('button', { class: 'primary', onclick: close }, 'Cancel'),
        ...say[2].map(([choice, label]) => h('button', { onclick: () => { close(); openDrive(d, choice); } }, label))));
  });
}

pd.on('quitting', () => {
  const m = document.getElementById('modal'), b = document.getElementById('modal-body');
  document.getElementById('viewerbar').classList.add('hidden');
  b.onclose = null; m.onclick = null; m.classList.remove('hidden');
  b.replaceChildren(h('h3', {}, 'Saving your library…'),
    h('p', { class: 'muted', style: 'margin:0' }, 'Keep the drive plugged in. This window closes by itself when it is done.'),
    h('div', { class: 'row' }, h('span', { class: 'spinner' })));
});
