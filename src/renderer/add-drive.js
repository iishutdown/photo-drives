/* global pd, h, svg, modal, toast, state, renderHome, setupDrive, openDrive, fmtBytes, ICON_DRIVE, ICON_NETWORK */
'use strict';
// "Add drive": a drive plugged into this computer, or a shared drive on the home network.

function addDrive() {
  modal((b, close) => chooseKind(b, close));
}

function chooseKind(b, close) {
  b.onclose = null;
  const option = (icon, title, text, onclick) => h('button', { class: 'choice', onclick }, svg(icon),
    h('div', {}, h('div', { class: 'name' }, title), h('div', { class: 'muted' }, text)));
  b.replaceChildren(h('h3', {}, 'Add a drive'),
    option(ICON_DRIVE, 'On this computer', 'A USB drive plugged into this computer.', () => localDrives(b, close)),
    option(ICON_NETWORK, 'On my network', 'A drive plugged into your router (like a Freebox), or shared by another computer.', () => findServers(b, close)),
    h('div', { class: 'actions' }, h('button', { onclick: close }, 'Cancel')));
}

// ---------- on this computer ----------
function localDrives(b, close) {
  const list = h('div', { class: 'choices' });
  const draw = () => {
    if (!list.isConnected && list.dataset.shown) return clearInterval(timer);
    const drives = state.drives.filter((d) => !d.network);
    list.replaceChildren(...(drives.length ? drives.map((d) => {
      const ready = d.isPhotoDrive || d.known;
      return h('button', { class: 'choice', disabled: d.status === 'starting' || d.status === 'stopping', onclick: () => { close(); if (ready) openDrive(d); else setupDrive(d); } }, svg(ICON_DRIVE),
        h('div', {}, h('div', { class: 'name' }, d.known ? d.known.name : d.label),
          h('div', { class: 'muted' }, `${fmtBytes(d.sizeBytes)} · ${ready ? 'has a photo library, click to open' : 'no photo library yet, click to set up'}`)));
    }) : [h('div', { class: 'muted' }, h('span', { class: 'spinner' }), 'Plug the drive in now. It will show up here by itself.')]));
  };
  draw();
  const timer = setInterval(draw, 1000);
  b.onclose = () => clearInterval(timer);
  b.replaceChildren(h('h3', {}, 'Drives on this computer'), list,
    h('div', { class: 'actions' }, h('button', { onclick: () => { clearInterval(timer); chooseKind(b, close); } }, 'Back')));
  list.dataset.shown = '1';
}

// ---------- on my network ----------
function findServers(b, close) {
  const list = h('div', { class: 'choices' });
  const err = h('div', { class: 'err' });
  const address = h('input', { placeholder: '192.168.1.254  or  \\\\192.168.1.254\\USB', spellcheck: 'false' });
  const next = async () => {
    err.textContent = '';
    try {
      const a = await pd.call('net:parse', address.value);
      if (a.share) connectShare(b, close, { host: a.host, name: a.host, user: a.user }, address.value);
      else chooseShare(b, close, { host: a.host, name: a.host, user: a.user });
    } catch (e) { err.textContent = e.message; }
  };
  address.addEventListener('keydown', (e) => { if (e.key === 'Enter') next(); });
  const search = async () => {
    list.replaceChildren(h('div', { class: 'muted' }, h('span', { class: 'spinner' }), 'Looking for drives on your network…'));
    let found = [];
    try { found = await pd.call('net:discover'); } catch (e) { err.textContent = e.message; }
    list.replaceChildren(...found.map((s) => h('button', { class: 'choice', onclick: () => (s.sharing ? chooseShare(b, close, s) : (err.textContent = FREEBOX_OFF)) }, svg(ICON_NETWORK),
      h('div', {}, h('div', { class: 'name' }, s.name), h('div', { class: 'muted' }, s.sharing ? s.host : 'File sharing is turned off')))));
    if (!found.length) list.append(h('div', { class: 'muted' }, 'Nothing that shares files was found.'));
    list.append(h('button', { class: 'small ghost', style: 'align-self:flex-start', onclick: search }, '↻ Search again'));
  };
  b.replaceChildren(h('h3', {}, 'Drives on your network'), list,
    h('label', {}, 'Or type its address', address), err,
    h('div', { class: 'actions' }, h('button', { onclick: () => chooseKind(b, close) }, 'Back'), h('button', { class: 'primary', onclick: next }, 'Next')));
  search();
}

const FREEBOX_OFF = 'File sharing is off on the Freebox. Open mafreebox.freebox.fr, go to Paramètres de la Freebox, then Partage Windows, and turn on file sharing.';

/** User name and password fields, shown only when the server wants them. */
function loginFields(user) {
  const name = h('input', { value: user || '', autocomplete: 'off', spellcheck: 'false' });
  const pass = h('input', { type: 'password', autocomplete: 'off' });
  const box = h('div', { class: 'choices hidden' }, h('label', {}, 'User name', name), h('label', {}, 'Password', pass));
  return { box, name, pass, show: () => { if (box.classList.contains('hidden')) { box.classList.remove('hidden'); name.focus(); } } };
}

async function chooseShare(b, close, server) {
  const list = h('div', { class: 'choices' });
  const err = h('div', { class: 'err' });
  const login = loginFields(server.user);
  if (server.user) login.show();
  const typed = h('input', { placeholder: 'Name of the shared drive', spellcheck: 'false' });
  const pick = (share) => connectShare(b, close, { ...server, user: login.name.value }, `\\\\${server.host}\\${share}`, login.pass.value);
  const load = async () => {
    err.textContent = ''; again.disabled = true;
    list.replaceChildren(h('div', { class: 'muted' }, h('span', { class: 'spinner' }), 'Asking for its drives…'));
    try {
      const shares = await pd.call('net:shares', server.host, login.name.value, login.pass.value);
      list.replaceChildren(...shares.map((s) => h('button', { class: 'choice', onclick: () => pick(s) }, svg(ICON_NETWORK), h('div', { class: 'name' }, s))));
      if (!shares.length) {
        list.append(h('div', { class: 'muted' }, server.isFreebox
          ? 'The Freebox answers, but it is not sharing any drive yet. Plug the USB drive into the Freebox, wait a few seconds, then click Refresh.'
          : 'It answers, but it is not sharing any drive.'));
      }
    } catch (e) {
      list.replaceChildren(); err.textContent = e.message;
      if (e.code === 'AUTH') login.show();
    }
    again.disabled = false;
  };
  const again = h('button', { onclick: load }, '↻ Refresh');
  const next = () => { if (typed.value.trim()) pick(typed.value.trim()); else load(); };
  for (const i of [typed, login.name, login.pass]) i.addEventListener('keydown', (e) => { if (e.key === 'Enter') next(); });
  b.replaceChildren(h('h3', {}, server.name), list, login.box,
    h('label', {}, 'Not in the list? Type its name', typed), err,
    h('div', { class: 'actions' }, h('button', { onclick: () => findServers(b, close) }, 'Back'), again, h('button', { class: 'primary', onclick: next }, 'Next')));
  await load();
}

/** Tries the drive; asks for a login only if it is needed. */
async function connectShare(b, close, server, address, password) {
  const status = h('div', { class: 'muted' });
  const err = h('div', { class: 'err' });
  const login = loginFields(server.user);
  login.pass.value = password || '';
  const go = h('button', { class: 'primary' }, 'Connect');
  const connect = async () => {
    go.disabled = true; err.textContent = '';
    status.replaceChildren(h('span', { class: 'spinner' }), 'Connecting…');
    try {
      const r = await pd.call('net:add', address, login.name.value, login.pass.value);
      close();
      state.drives = await pd.call('drives:list'); renderHome();
      const d = state.drives.find((x) => x.fsUuid === r.id);
      if (r.hasLibrary) toast('Drive added. Click it to open your photos.');
      else if (d) setupDrive(d);
    } catch (e) {
      status.replaceChildren(); err.textContent = e.message;
      if (e.code === 'AUTH') login.show();
    }
    go.disabled = false;
  };
  go.onclick = connect;
  for (const i of [login.name, login.pass]) i.addEventListener('keydown', (e) => { if (e.key === 'Enter') connect(); });
  b.replaceChildren(h('h3', {}, 'Connect to the drive'), h('div', { class: 'muted', style: 'overflow-wrap:anywhere' }, address), status, login.box, err,
    h('div', { class: 'actions' }, h('button', { onclick: () => findServers(b, close) }, 'Back'), go));
  await connect();
}

/** The saved login no longer works: ask for it again. */
function networkLogin(d) {
  modal((b, close) => connectShare(b, close, { host: d.device, name: d.label, user: '' }, d.device));
}

async function disconnectDrive(d) {
  try { await pd.call('drives:close', d.known.id); toast('Disconnected.'); }
  catch (e) { toast(e.message, 8000); }
}

function removeNetworkDrive(d) {
  modal((b, close) => b.append(h('h3', {}, 'Remove this network drive?'),
    h('p', { class: 'muted', style: 'margin:0' }, 'It only leaves this screen. Nothing on the drive is deleted, and you can add it again later.'),
    h('div', { class: 'actions' }, h('button', { onclick: close }, 'Cancel'),
      h('button', { class: 'primary', onclick: async () => { close(); try { await pd.call('net:forget', d.fsUuid); } catch (e) { toast(e.message, 8000); } } }, 'Remove'))));
}
