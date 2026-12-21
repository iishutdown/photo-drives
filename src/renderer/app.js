/* global pd, SETTINGS_SCHEMA */
'use strict';

// ---------- tiny DOM helper (text is always set as text, never as HTML) ----------
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') el.setAttribute('style', v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
  return el;
}
function svg(markup) { const t = document.createElement('template'); t.innerHTML = markup.trim(); return t.content.firstChild; }

const ICON_DRIVE = '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="3" y="5" width="18" height="14" rx="3"/><circle cx="16.5" cy="15" r="1"/><path d="M7 15h5"/></svg>';
const ICON_NETWORK = '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><rect x="3" y="13" width="18" height="7" rx="2.5"/><circle cx="17" cy="16.5" r=".9"/><path d="M7 16.5h4M8.5 9.5a5 5 0 0 1 7 0M6 6.5a8.6 8.6 0 0 1 12 0"/></svg>';
const ICON_LOGO = '<svg class="logo" xmlns="http://www.w3.org/2000/svg" viewBox="100 88 591 591"><path fill="#fa2921" d="M375.5 267.6c38.6 34.2 69.8 70.9 89.8 105.4 34.4-61.5 57.4-134.7 57.7-181.2v-1c0-68.9-68.8-95.7-128-95.7s-128 26.8-128 95.7v3.8c33 14.6 72.1 40.9 108.5 73"/><path fill="#ed79b5" d="M164.7 455.6c24.2-26.8 61.2-56 103-80.6 44.5-26.2 89-44.5 128-52.8-47.9-51.8-110.3-96.3-154.6-111l-.8-.2c-65.6-21.3-112.4 35.8-130.7 92.1-18.3 56.4-14 130 51.6 151.4z"/><path fill="#ffb400" d="M681 302.2c-18.2-56.3-65-113.5-130.6-92.2l-3.5 1.2c-3.8 36-16.6 81.3-36 125.8-20.6 47.3-45.8 88.2-72.5 118 69.2 13.7 145.9 13 190.3-1.2q.5 0 .8-.3c65.6-21.3 69.9-95 51.6-151.3"/><path fill="#1e83f7" d="M336.5 510.7c-11.1-50.4-14.8-98.4-10.7-138-64 29.5-125.6 75.2-153.2 112.7l-.5.7c-40.6 55.8-.7 118 47.2 152.7 48 34.9 119.4 53.6 159.9-2.2l2.2-3c-18.1-31.3-34.4-75.5-44.9-122.9"/><path fill="#18c249" d="M617.6 482.5c-35.4 7.6-82.4 9.3-130.7 4.7-51.4-5-98.2-16.3-134.7-32.5 8.4 70 32.8 142.7 59.9 180.6l.5.7c40.5 55.8 112 37 159.9 2.2s87.8-96.9 47.3-152.7z"/></svg>'; // Immich logo (© Immich project)
const ICON_EMPTY = '<svg viewBox="0 0 160 160" fill="none"><rect x="28" y="40" width="104" height="80" rx="16" stroke="#3a3a46" stroke-width="4"/><circle cx="110" cy="96" r="5" fill="#3a3a46"/><path d="M48 96h34" stroke="#3a3a46" stroke-width="4" stroke-linecap="round"/><path d="M80 6v22M80 28l-8-8M80 28l8-8" stroke="#4250af" stroke-width="4" stroke-linecap="round"/></svg>';

const app = document.getElementById('app');
const state = { screen: 'home', drives: [], drive: null, profiles: [], editing: false, current: null };

const fmtBytes = (n) => { if (!n && n !== 0) return '?'; const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; while (n >= 1000 && i < 4) { n /= 1000; i++; } return `${n.toFixed(n < 10 && i ? 1 : 0)} ${u[i]}`; };
const initials = (name) => (name || '?').trim().split(/\s+/).map((w) => w[0]).slice(0, 1).join('').toUpperCase();

function toast(msg, ms = 4000) {
  const t = document.getElementById('toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.add('hidden'), ms);
}

function modal(build) {
  const m = document.getElementById('modal'), body = document.getElementById('modal-body');
  body.replaceChildren(); m.classList.remove('hidden');
  if (state.screen === 'viewer') pd.call('view:visible', false);
  const close = () => { m.classList.add('hidden'); if (state.screen === 'viewer') pd.call('view:visible', true); if (body.onclose) body.onclose(); };
  build(body, close);
  const first = body.querySelector('input'); if (first) setTimeout(() => first.focus(), 30);
  m.onclick = (e) => { if (e.target === m) close(); };
  return close;
}

// ---------- home: drives ----------
function renderHome() {
  state.screen = 'home';
  const drives = state.drives;
  const page = h('div', { class: 'page' },
    h('div', { class: 'topline' },
      h('div', { class: 'brand' }, svg(ICON_LOGO), 'Photo Drives'),
      h('div', { class: 'spacer' }),
      h('button', { class: 'primary', id: 'add-drive', onclick: addDrive }, '＋ Add drive'),
      h('button', { onclick: renderSettings }, '⚙  Settings')));

  if (!drives.length) {
    page.append(h('div', { class: 'empty' }, svg(ICON_EMPTY),
      h('h1', {}, 'No drive plugged in'),
      h('p', {}, 'Plug in one of your photo drives. It will show up here by itself. For a drive on your network, such as one plugged into your router, use Add drive.')));
  } else {
    page.append(h('h1', {}, 'Your drives'), h('p', { class: 'muted' }, 'Choose a drive to see its profiles.'));
    const grid = h('div', { class: 'grid', style: 'margin-top:22px' });
    for (const d of drives) grid.append(driveCard(d));
    page.append(grid);
  }
  app.replaceChildren(page);
}

function driveCard(d) {
  const used = d.sizeBytes && d.freeBytes !== null ? (d.sizeBytes - d.freeBytes) / d.sizeBytes : null;
  const busy = d.status === 'starting' || d.status === 'stopping';
  const name = d.known ? d.known.name : d.label;
  const openable = d.isPhotoDrive || d.known;
  const card = h('div', { class: 'drive' + (openable && !busy ? ' clickable' : '') },
    h('div', { class: 'row' }, svg(d.network ? ICON_NETWORK : ICON_DRIVE),
      h('div', { style: 'min-width:0' }, h('div', { class: 'name' }, name), h('div', { class: 'muted', style: 'font-size:13px;overflow-wrap:anywhere' }, `${d.network ? d.device : d.label} · ${fmtBytes(d.sizeBytes)}`))),
    used !== null ? h('div', {}, h('div', { class: 'bar' }, h('div', { style: `width:${Math.round(used * 100)}%` })),
      h('div', { class: 'muted', style: 'font-size:12px;margin-top:6px' }, `${fmtBytes(d.freeBytes)} free`)) : null,
    h('div', { class: 'status ' + d.status }, busy ? h('span', { class: 'spinner' }) : null,
      d.message || (openable ? (d.mounted ? (d.network ? 'Photo drive · on your network' : 'Photo drive') : d.network ? 'Not reachable right now' : 'Photo drive · not mounted') : 'No photo library on this drive')),
    h('div', { class: 'row' },
      openable ? h('button', { class: 'primary', disabled: busy, onclick: (e) => { e.stopPropagation(); openDrive(d); } }, d.status === 'open' ? 'Show profiles' : 'Open')
        : h('button', { disabled: busy, onclick: (e) => { e.stopPropagation(); setupDrive(d); } }, 'Set up this drive'),
      h('div', { class: 'spacer' }),
      d.network
        ? (d.status === 'open'
          ? h('button', { class: 'ghost', title: 'Stop using this drive', onclick: (e) => { e.stopPropagation(); disconnectDrive(d); } }, 'Disconnect')
          : h('button', { class: 'ghost', title: 'Take this drive off the home screen', disabled: busy, onclick: (e) => { e.stopPropagation(); removeNetworkDrive(d); } }, 'Remove'))
        : h('button', { class: 'ghost', title: 'Stop and safely remove', disabled: busy, onclick: (e) => { e.stopPropagation(); eject(d); } }, '⏏ Eject')));
  if (openable && !busy) card.addEventListener('click', () => openDrive(d));
  return card;
}

async function openDrive(d) {
  try {
    const known = d.status === 'open' && d.known ? d.known : await pd.call('drives:open', d.fsUuid);
    state.drive = known;
    await loadProfiles();
  } catch (e) {
    if (d.network && e.code === 'AUTH') return networkLogin(d);
    if (e.code === 'UNFINISHED') return setupDrive(d, true);
    toast(e.message, 8000);
  }
}

async function eject(d) {
  try { await pd.call('drives:eject', d.fsUuid); toast('You can unplug the drive now.'); }
  catch (e) { toast(e.message, 8000); }
}

function setupDrive(d, unfinished) {
  modal((b, close) => {
    const name = h('input', { value: (d.known && d.known.name) || d.label || 'Photos' });
    const prof = h('input', { placeholder: 'Your name' });
    const err = h('div', { class: 'err' });
    const go = h('button', { class: 'primary' }, 'Set up');
    go.onclick = async () => {
      go.disabled = true; err.textContent = 'Setting up… this takes a few minutes the first time.';
      try { state.drive = await pd.call('drives:setup', d.fsUuid, name.value, prof.value || 'Me'); close(); await loadProfiles(); }
      catch (e) { err.textContent = e.message; go.disabled = false; }
    };
    b.append(h('h3', {}, unfinished ? 'Finish setting up this drive' : 'Set up this drive for photos'),
      h('p', { class: 'muted', style: 'margin:0' }, unfinished ? 'The first setup stopped before it was finished. Name your profile to complete it.' : 'This creates a new, empty photo library on the drive. Files already on the drive are not touched.'),
      h('label', {}, 'Drive name', name), h('label', {}, 'First profile', prof), err,
      h('div', { class: 'actions' }, h('button', { onclick: close }, 'Cancel'), go));
  });
}

// ---------- profiles ----------
async function loadProfiles() {
  state.screen = 'profiles';
  app.replaceChildren(h('div', { class: 'page who' }, h('h1', {}, h('span', { class: 'spinner' }), 'Loading profiles…')));
  try { state.profiles = await pd.call('profiles:list', state.drive.id); renderProfiles(); }
  catch (e) { toast(e.message, 8000); renderHome(); }
}

function avatarEl(p, cls = 'avatar') {
  return h('div', { class: `${cls} c-${p.avatarColor || 'primary'}` }, p.avatar ? h('img', { src: p.avatar, alt: '' }) : initials(p.name));
}

function renderProfiles() {
  state.screen = 'profiles';
  const tiles = h('div', { class: 'tiles' });
  for (const p of state.profiles) {
    const av = avatarEl(p);
    if (state.editing) av.append(h('div', { class: 'badge' }, '✎'));
    tiles.append(h('button', { class: 'tile', onclick: () => (state.editing ? editProfile(p) : openProfile(p)) },
      av, h('div', { class: 'tname' }, p.name), p.hasPin ? h('div', { class: 'lock' }, '🔒 PIN') : null));
  }
  if (state.editing) tiles.append(h('button', { class: 'tile', onclick: addProfile }, h('div', { class: 'avatar add' }, '+'), h('div', { class: 'tname' }, 'Add profile')));

  app.replaceChildren(h('div', { class: 'page' },
    h('div', { class: 'topline' },
      h('button', { class: 'ghost', onclick: () => { state.editing = false; renderHome(); } }, '← Drives'),
      h('div', { class: 'muted' }, state.drive.name),
      h('div', { class: 'spacer' }),
      h('button', { class: 'ghost', onclick: renameDrive }, 'Rename drive'),
      h('button', { class: 'phone-btn' + (window.phoneSharingOn ? ' on' : ''), onclick: () => connectPhone(null) }, window.phoneSharingOn ? '📱 Phone sharing on' : '📱 Connect your phone'),
      h('button', { onclick: renderSettings }, '⚙  Settings')),
    h('div', { class: 'who' },
      h('h1', {}, state.editing ? 'Edit profiles' : 'Who\'s looking?'),
      tiles,
      h('div', { style: 'margin-top:48px' },
        h('button', { onclick: () => { state.editing = !state.editing; renderProfiles(); } }, state.editing ? 'Done' : 'Edit profiles')))));
}

function renameDrive() {
  modal((b, close) => {
    const name = h('input', { value: state.drive.name });
    b.append(h('h3', {}, 'Rename drive'), h('label', {}, 'Name', name),
      h('div', { class: 'actions' }, h('button', { onclick: close }, 'Cancel'),
        h('button', { class: 'primary', onclick: async () => { await pd.call('drives:rename', state.drive.id, name.value); state.drive.name = name.value; close(); renderProfiles(); } }, 'Save')));
  });
}

function addProfile() {
  modal((b, close) => {
    const name = h('input', { placeholder: 'Name' }); const err = h('div', { class: 'err' });
    b.append(h('h3', {}, 'Add profile'), h('p', { class: 'muted', style: 'margin:0' }, 'A new account with its own photos on this drive.'),
      h('label', {}, 'Name', name), err,
      h('div', { class: 'actions' }, h('button', { onclick: close }, 'Cancel'),
        h('button', { class: 'primary', onclick: async () => {
          if (!name.value.trim()) return;
          try { await pd.call('profiles:add', state.drive.id, name.value); close(); await loadProfiles(); } catch (e) { err.textContent = e.message; }
        } }, 'Add')));
  });
}

function editProfile(p) {
  modal((b, close) => {
    const name = h('input', { value: p.name });
    const err = h('div', { class: 'err' });
    const act = (fn) => async () => { try { err.textContent = ''; await fn(); } catch (e) { err.textContent = e.message; } };
    const pinNew = h('input', { class: 'pin-input', type: 'password', inputmode: 'numeric', maxlength: 8, placeholder: p.hasPin ? 'new PIN' : '4–8 digits' });
    b.append(
      h('div', { class: 'row', style: 'gap:16px' }, avatarEl(p, 'avatar'), h('div', {},
        h('button', { onclick: act(async () => { if (await pd.call('profiles:pickAvatar', state.drive.id, p.id)) { close(); await loadProfiles(); } }) }, 'Change picture'),
        p.avatar ? h('div', { style: 'margin-top:8px' }, h('button', { class: 'ghost', onclick: act(async () => { await pd.call('profiles:removeAvatar', state.drive.id, p.id); close(); await loadProfiles(); }) }, 'Remove picture')) : null)),
      h('label', {}, 'Name', name),
      h('label', {}, p.hasPin ? 'PIN (asked before opening this profile)' : 'PIN (optional, asked before opening this profile)', pinNew),
      p.hasPin ? h('button', { class: 'danger', onclick: act(async () => { await pd.call('profiles:setPin', state.drive.id, p.id, null); close(); await loadProfiles(); }) }, 'Remove PIN') : null,
      err,
      h('div', { class: 'actions' }, h('button', { onclick: close }, 'Cancel'),
        h('button', { class: 'primary', onclick: act(async () => {
          if (name.value.trim() && name.value.trim() !== p.name) await pd.call('profiles:rename', state.drive.id, p.id, name.value);
          if (pinNew.value) await pd.call('profiles:setPin', state.drive.id, p.id, pinNew.value);
          close(); await loadProfiles();
        }) }, 'Save')));
    b.querySelector('.avatar').style.cssText = 'width:96px;height:96px;font-size:40px';
  });
}

function askPin(p) {
  return new Promise((resolve) => {
    modal((b, close) => {
      const pin = h('input', { class: 'pin-input', type: 'password', inputmode: 'numeric', maxlength: 8 });
      const err = h('div', { class: 'err' });
      const ok = async () => {
        try { await pd.call('profiles:open', state.drive.id, p.id, pin.value); close(); resolve(true); }
        catch (e) { err.textContent = e.code === 'PIN' ? 'Wrong PIN' : e.message; pin.value = ''; pin.focus(); }
      };
      pin.addEventListener('keydown', (e) => { if (e.key === 'Enter') ok(); });
      b.append(h('div', { style: 'text-align:center' }, avatarEl(p)), h('h3', { style: 'text-align:center' }, `PIN for ${p.name}`), pin, err,
        h('div', { class: 'actions' }, h('button', { onclick: () => { close(); resolve(false); } }, 'Cancel'), h('button', { class: 'primary', onclick: ok }, 'Open')));
      b.firstChild.firstChild.style.margin = '0 auto';
    });
  });
}

async function openProfile(p) {
  try {
    if (p.hasPin) { if (!(await askPin(p))) return; }
    else await pd.call('profiles:open', state.drive.id, p.id);
    state.current = p; state.screen = 'viewer';
    const who = document.getElementById('vb-who');
    who.replaceChildren(avatarEl(p, 'mini'), p.name);
    document.getElementById('vb-drive').textContent = state.drive.name;
    document.getElementById('viewerbar').classList.remove('hidden');
    app.replaceChildren();
  } catch (e) { toast(e.message, 8000); }
}

function leaveViewer() {
  document.getElementById('viewerbar').classList.add('hidden');
  pd.call('view:close');
  if (state.drive) loadProfiles(); else renderHome();
}
document.getElementById('vb-back').onclick = leaveViewer;
document.getElementById('vb-phone').onclick = () => connectPhone(state.current);

// ---------- settings ----------
const getPath = (o, p) => p.split('.').reduce((a, k) => (a && typeof a === 'object' ? a[k] : undefined), o);
function setPath(o, p, v) {
  const ks = p.split('.'); let cur = o;
  ks.slice(0, -1).forEach((k) => { if (typeof cur[k] !== 'object' || cur[k] === null) cur[k] = {}; cur = cur[k]; });
  cur[ks[ks.length - 1]] = v;
}

async function renderSettings() {
  const back = state.screen === 'profiles' ? renderProfiles : renderHome;
  state.screen = 'settings';
  const s = await pd.call('settings:get');
  const current = await pd.call('settings:current').catch(() => null);
  const inputs = [];

  const sections = SETTINGS_SCHEMA.map((sec) => h('section', {},
    h('h2', {}, sec.title), sec.hint ? h('p', { class: 'muted', style: 'margin-top:-6px;font-size:13px' }, sec.hint) : null,
    ...sec.fields.map((f) => {
      const isStack = f.path.startsWith('@stack.');
      const val = isStack ? s.stack[f.path.slice(7)] : getPath(s.immich, f.path);
      const cur = current ? getPath(current, f.path) : undefined;
      let input;
      if (f.type === 'number') {
        input = h('input', { type: 'number', min: f.min, max: f.max, step: f.step || 1, value: val ?? '', placeholder: cur !== undefined ? `drive: ${cur}` : 'keep drive setting' });
      } else {
        const opts = f.type === 'bool' ? [['true', 'On'], ['false', 'Off']] : f.options;
        input = h('select', {}, f.required ? null : h('option', { value: '' }, cur !== undefined ? `Keep drive setting (${cur})` : 'Keep drive setting'),
          ...opts.map(([v, l]) => h('option', { value: v, selected: String(val) === v }, l)));
      }
      inputs.push({ f, input, isStack });
      return h('div', { class: 'field' }, h('div', {}, h('div', {}, f.label), f.hint ? h('div', { class: 'hint' }, f.hint) : null), input);
    })));

  const status = h('span', { class: 'muted' });
  const save = h('button', { class: 'primary' }, 'Save settings');
  save.onclick = async () => {
    const immich = {}; const stack = { ...s.stack };
    for (const { f, input, isStack } of inputs) {
      if (input.value === '') continue;
      let v = input.value;
      if (f.type === 'number') v = Number(v);
      else if (f.type === 'bool') v = v === 'true';
      if (isStack) stack[f.path.slice(7)] = v; else setPath(immich, f.path, v);
    }
    save.disabled = true; status.textContent = 'Saving…';
    try {
      const res = await pd.call('settings:set', immich, stack);
      status.textContent = res.length ? res.join(' · ') : 'Saved. It will be applied to each drive when you open it.';
    } catch (e) { status.textContent = e.message; }
    save.disabled = false;
  };

  app.replaceChildren(h('div', { class: 'page settings' },
    h('div', { class: 'topline' }, h('button', { class: 'ghost', onclick: back }, '← Back'), h('div', { class: 'spacer' })),
    h('h1', {}, 'Settings'),
    h('p', { class: 'muted' }, 'These apply to every drive. You can change them with no drive plugged in; each drive gets them when it is opened.'),
    ...sections,
    h('div', { class: 'savebar' }, status, save)));
}

// ---------- events ----------
pd.on('drives', (cards) => { state.drives = cards; if (state.screen === 'home') renderHome(); });
pd.on('drive-lost', (id, network) => {
  if (window.phoneSharingOn) setPhoneButtons(false);
  if (state.drive && state.drive.id === id) {
    document.getElementById('viewerbar').classList.add('hidden');
    state.drive = null; toast(network ? 'The network drive stopped answering.' : 'The drive was unplugged.'); renderHome();
  }
});
pd.on('view:closed', leaveViewer);

pd.call('drives:list').then((c) => { state.drives = c; renderHome(); });
