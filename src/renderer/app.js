/* global pd, icon, driveArt, SETTINGS_SCHEMA, addDrive, removeDrive, networkLogin, disconnectDrive, connectPhone, openingProgress, trackOpening, withBusy, profileSkeleton, askBeforeOpening, importLine, openForUploads, openGallery, closeGallery */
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
  for (const kid of kids.flat(Infinity)) if (kid !== null && kid !== undefined && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
  return el;
}
function svg(markup) { const t = document.createElement('template'); t.innerHTML = markup.trim(); return t.content.firstChild; }

const ICON_DRIVE = '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="3" y="5" width="18" height="14" rx="3"/><circle cx="16.5" cy="15" r="1"/><path d="M7 15h5"/></svg>';
const ICON_NETWORK = '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><rect x="3" y="13" width="18" height="7" rx="2.5"/><circle cx="17" cy="16.5" r=".9"/><path d="M7 16.5h4M8.5 9.5a5 5 0 0 1 7 0M6 6.5a8.6 8.6 0 0 1 12 0"/></svg>';
const ICON_LOGO = '<svg class="logo" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" xmlns:c2pa="http://c2pa.org/manifest"><defs><linearGradient id="logo-bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3aa0ff"/><stop offset="1" stop-color="#0a4fd6"/></linearGradient><linearGradient id="logo-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffb457"/><stop offset="1" stop-color="#ff6f7d"/></linearGradient><linearGradient id="logo-top" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#dfe6f1"/></linearGradient><clipPath id="logo-photo"><rect x="312" y="196" width="400" height="430" rx="34"/></clipPath></defs><rect x="52" y="52" width="920" height="920" rx="212" fill="url(#logo-bg)"/><rect x="286" y="170" width="452" height="470" rx="56" fill="#fff"/><g clip-path="url(#logo-photo)"><rect x="312" y="196" width="400" height="430" fill="url(#logo-sky)"/><circle cx="600" cy="312" r="48" fill="#fff4d6"/><path d="M290 600 440 372q18-26 36 0l150 228z" fill="#7a3f9d"/><path d="M470 620 598 452q18-22 36 0l130 168z" fill="#4c2a80"/></g><path d="M262 560h500q34 0 44 32l38 118H180l38-118q10-32 44-32z" fill="#c3cede"/><rect x="180" y="668" width="664" height="164" rx="52" fill="url(#logo-top)"/><rect x="250" y="738" width="230" height="24" rx="12" fill="#9fb0c8"/><circle cx="756" cy="750" r="26" fill="#2fd158"/><metadata><c2pa:manifest>AAAWgmp1bWIAAAAeanVtZGMycGEAEQAQgAAAqgA4m3EDYzJwYQAAABZcanVtYgAAAEdqdW1kYzJtYQARABCAAACqADibcQN1cm46YzJwYTpiMTc5NzJmNS1mMjgzLTQ2OWMtYjE2Ny1kZTJjZDkyYzA3MGMAAAADl2p1bWIAAAApanVtZGMyYXMAEQAQgAAAqgA4m3EDYzJwYS5hc3NlcnRpb25zAAAAALxqdW1iAAAARGp1bWRjYm9yABEAEIAAAKoAOJtxE2MycGEuaW5ncmVkaWVudC52MwAAAAAYYzJzaBTiCHZNqQ9NirYtc7Ta3LkAAABwY2JvcqNpZGM6Zm9ybWF0bWltYWdlL3N2Zyt4bWxqaW5zdGFuY2VJRHgseG1wOmlpZDo0ODM4YjJkOC1hMmI4LTQ5NTktODY5Ny0zM2NlNDk5NzljYjZscmVsYXRpb25zaGlwaHBhcmVudE9mAAAB4mp1bWIAAABBanVtZGNib3IAEQAQgAAAqgA4m3ETYzJwYS5hY3Rpb25zLnYyAAAAABhjMnNoBPsEv9jGX8OVFFan2ALU3AAAAZljYm9yomdhY3Rpb25zgqJmYWN0aW9ua2MycGEub3BlbmVkanBhcmFtZXRlcnOha2luZ3JlZGllbnRzgaJjdXJseC1zZWxmI2p1bWJmPWMycGEuYXNzZXJ0aW9ucy9jMnBhLmluZ3JlZGllbnQudjNkaGFzaFggqHW6fOXYDtWDFfKKYMTtQWu+rhbbWdWSlyngrlIxqn2kZmFjdGlvbngdY29tLmFudGhyb3BpYy5jbGF1ZGUucHJvdmlkZWRqcGFyYW1ldGVyc6F4H2NvbS5hbnRocm9waWMub3JpZ2luLWNvbmZpZGVuY2VndW5rbm93bmtkZXNjcmlwdGlvbnhmQ2xhdWRlIHByb3ZpZGVkIHRoaXMgZmlsZSBhdCB0aGUgcmVxdWVzdCBvZiBhIHVzZXIgYW5kIG1heSBoYXZlIGNyZWF0ZWQgb3IgbW9kaWZpZWQgdGhlIGZpbGUgY29udGVudHMubXNvZnR3YXJlQWdlbnShZG5hbWVmQ2xhdWRlcmFsbEFjdGlvbnNJbmNsdWRlZPUAAADIanVtYgAAAEBqdW1kY2JvcgARABCAAACqADibcRNjMnBhLmhhc2guZGF0YQAAAAAYYzJzaH/oFcSEnl9pazzNLe0updoAAACAY2JvcqVjYWxnZnNoYTI1NmNwYWRMAAAAAAAAAAAAAAAAZGhhc2hYICGCtyWBRwsezcknnvy0DyMbD7LrD98t30m2LuPaXLpbZG5hbWVuanVtYmYgbWFuaWZlc3RqZXhjbHVzaW9uc4GiZXN0YXJ0GQWRZmxlbmd0aBkeBAAAAj5qdW1iAAAAJ2p1bWRjMmNsABEAEIAAAKoAOJtxA2MycGEuY2xhaW0udjIAAAACD2Nib3KlY2FsZ2ZzaGEyNTZpc2lnbmF0dXJleE1zZWxmI2p1bWJmPS9jMnBhL3VybjpjMnBhOmIxNzk3MmY1LWYyODMtNDY5Yy1iMTY3LWRlMmNkOTJjMDcwYy9jMnBhLnNpZ25hdHVyZWppbnN0YW5jZUlEeCx4bXA6aWlkOjgzNjA2ZGM2LTlhYTItNDAxMC1iODBmLTQ1MzlhMjRmMzZkZnJjcmVhdGVkX2Fzc2VydGlvbnODomN1cmx4LXNlbGYjanVtYmY9YzJwYS5hc3NlcnRpb25zL2MycGEuaW5ncmVkaWVudC52M2RoYXNoWCCodbp85dgO1YMV8opgxO1Ba76uFttZ1ZKXKeCuUjGqfaJjdXJseCpzZWxmI2p1bWJmPWMycGEuYXNzZXJ0aW9ucy9jMnBhLmFjdGlvbnMudjJkaGFzaFggw6THZkL1Kt39yiwDxrPcwNLHa1JSMDRBKSm52qWmbrmiY3VybHgpc2VsZiNqdW1iZj1jMnBhLmFzc2VydGlvbnMvYzJwYS5oYXNoLmRhdGFkaGFzaFgg6x8OMOs6H+3mwgaCQ6EFXKMk6oQTPfvW21znb2suCFJ0Y2xhaW1fZ2VuZXJhdG9yX2luZm+jZG5hbWVvQW50aHJvcGljIEZpbGVzZ3ZlcnNpb25lMS4wLjBrc3BlY1ZlcnNpb25lMi40LjAAABA4anVtYgAAAChqdW1kYzJjcwARABCAAACqADibcQNjMnBhLnNpZ25hdHVyZQAAABAIY2JvctKEWQISogEmGCFZAgowggIGMIIBjaADAgECAhRA5aAK7sI50L64g/oGQgU9Z1UTADAKBggqhkjOPQQDAzBJMRcwFQYDVQQKEw5BbnRocm9waWMsIFBCQzEuMCwGA1UEAxMlQW50aHJvcGljIENvbnRlbnQgQ3JlZGVudGlhbHMgUm9vdCBDQTAeFw0yNjA4MDcxODQzNTZaFw0yODA4MDYxOTQzNTZaMEQxFzAVBgNVBAoTDkFudGhyb3BpYywgUEJDMSkwJwYDVQQDEyBBbnRocm9waWMgQ2xhdWRlIENvbnRlbnQgU2lnbmluZzBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABJh6CmvLUBgFFNU0vUKlOVtE6djd17L5SuwX0LemFisBM3dkd/3cyjxFA3Qo5S46fX0/ihY0VZ7mfb9KF703t5OjWDBWMA4GA1UdDwEB/wQEAwIHgDAVBgNVHSUEDjAMBgorBgEEAYPoXgIBMAwGA1UdEwEB/wQCMAAwHwYDVR0jBBgwFoAUzlHiBIFOZFsj+OPEz5o+nMHXXMIwCgYIKoZIzj0EAwMDZwAwZAIwMXMdFJ4BetLLVY7ORuE9noqbbAZOZn/aArXyTwFAZfKrPzxF2vPoJNf1+UCdg1XGAjBwX1zd9WGqYkqmL5SFqw1QySjr1zJfpJM9+1rdDwSPLMOPOjKuiXjoU/pUUeG9RwmhY3BhZFkNngAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPZYQLmhwlzV+gkPrZJcKpW7l7RL9ZQ70t+sJf5L9LYpKORinq4+GhK6yb7sKdd0UuRh8sjmsKiGY+MZaLViO74g1LU=</c2pa:manifest></metadata></svg>'; // the same drawing as assets/logo.svg

const app = document.getElementById('app');
const state = { screen: 'home', drives: [], drive: null, profiles: [], editing: false, current: null };

const fmtBytes = (n) => { if (!n && n !== 0) return '?'; const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; while (n >= 1000 && i < 4) { n /= 1000; i++; } return `${n.toFixed(n < 10 && i ? 1 : 0)} ${u[i]}`; };
const initials = (name) => (name || '?').trim().split(/\s+/).map((w) => w[0]).slice(0, 1).join('').toUpperCase();

function toast(msg, ms = 4000) {
  const t = document.getElementById('toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.add('hidden'), ms);
}

let modalNow = 0;
function modal(build) {
  const m = document.getElementById('modal'), body = document.getElementById('modal-body');
  const mine = ++modalNow;
  if (body.onclose) body.onclose();
  body.onclose = null;
  body.replaceChildren(); m.classList.remove('hidden');
  if (state.screen === 'viewer') pd.call('view:visible', false);
  const close = () => {
    if (mine !== modalNow) return; // another window took its place
    modalNow++;
    m.classList.add('hidden'); if (state.screen === 'viewer') pd.call('view:visible', true);
    const done = body.onclose; body.onclose = null; if (done) done();
  };
  build(body, close);
  const first = body.querySelector('input'); if (first) setTimeout(() => first.focus(), 30);
  m.onclick = (e) => { if (e.target === m) close(); };
  return close;
}

/** A toolbar button that shows only a symbol; its name is the tooltip. */
const tool = (name, label, onclick, cls = 'glass round') => h('button', { class: cls, title: label, 'aria-label': label, onclick }, icon(name));

/** The bar on top of a screen you can go back from. The back button stays at one spot, in the gallery too. */
function topBar(label, back, ...rest) {
  return h('header', { class: 'appbar' }, h('button', { class: 'glass back', title: label, 'aria-label': `Back to ${label.toLowerCase()}`, onclick: back }, icon('back')), ...rest);
}

// ---------- home: drives ----------
/** Only drives the user added; one being added shows up as soon as it starts. */
const homeDrives = () => state.drives.filter((d) => d.added || d.status === 'starting');
let home = null; // what the home screen shows now: { grid, cards: Map(fsUuid -> { key, el, progress }) }

function renderHome() {
  state.screen = 'home';
  const drives = homeDrives();
  const bar = h('header', { class: 'appbar' }, h('div', { class: 'spacer' }),
    tool('gear', 'Settings', renderSettings),
    h('button', { class: 'primary', id: 'add-drive', onclick: addDrive }, icon('plus'), 'Add Drive'));
  const page = h('div', { class: 'page home' });

  home = { grid: null, cards: new Map() };
  if (!drives.length) {
    page.append(h('div', { class: 'empty enter' }, driveArt(false, 'none', 'art big'),
      h('h1', {}, 'Plug In a Drive'),
      h('p', {}, 'Your photo drives show up here by themselves. For a new one, choose Add Drive.')));
  } else {
    page.append(h('h1', {}, 'Drives'));
    home.grid = h('div', { class: 'grid' });
    page.append(home.grid);
    updateHome();
    [...home.grid.children].forEach((el, i) => { el.classList.add('enter'); el.style.setProperty('--i', i); });
  }
  app.replaceChildren(bar, page);
}

/** Changes only the cards that changed, so running animations don't start over. */
function updateHome() {
  const drives = homeDrives();
  if (!home || !!home.grid !== !!drives.length) return renderHome();
  if (!home.grid) return;
  for (const [id, c] of home.cards) if (!drives.some((d) => d.fsUuid === id)) { c.el.remove(); home.cards.delete(id); }
  drives.forEach((d, i) => {
    const old = home.cards.get(d.fsUuid);
    const opening = d.status === 'starting';
    const key = JSON.stringify(opening ? { ...d, message: '', step: 0 } : d);
    if (old && old.key === key) { if (old.progress) old.progress.update(d); return; }
    const progress = opening ? openingProgress(d) : null;
    const el = driveCard(d, progress);
    if (old) old.el.replaceWith(el);
    else home.grid.insertBefore(el, home.grid.children[i] || null);
    home.cards.set(d.fsUuid, { key, el, progress });
  });
}

function driveCard(d, progress) {
  const used = d.sizeBytes && d.freeBytes !== null ? (d.sizeBytes - d.freeBytes) / d.sizeBytes : null;
  const busy = d.status === 'starting' || d.status === 'stopping';
  const name = d.known ? d.known.name : d.label;
  const openable = d.isPhotoDrive || d.known;
  const click = (fn) => (e) => { e.stopPropagation(); fn(e.currentTarget); };
  const card = h('div', { class: 'drive' + (openable && !busy ? ' clickable' : '') + (busy ? ' busy' : '') },
    h('button', { class: 'ghost remove', title: 'Remove from this screen', 'aria-label': `Remove ${name} from this screen`, disabled: busy || (!d.network && !d.known), onclick: click(() => removeDrive(d)) }, icon('close')),
    driveArt(d.network, d.status),
    h('div', { class: 'head' }, h('div', { class: 'name' }, name), h('div', { class: 'sub' }, `${d.network ? d.device : d.label} · ${fmtBytes(d.sizeBytes)}`)),
    used !== null && !progress ? h('div', { class: 'space' }, h('div', { class: 'bar' }, h('div', { style: `width:${Math.round(used * 100)}%` })),
      h('div', { class: 'sub' }, `${fmtBytes(d.freeBytes)} free`)) : null,
    progress ? progress.el : h('div', { class: 'status ' + d.status }, busy ? h('span', { class: 'spinner' }) : null,
      d.message || (openable ? (d.mounted ? (d.network ? 'Photo drive · on your network' : 'Photo drive') : d.network ? 'Not reachable right now' : 'Photo drive · not mounted') : 'No photo library on this drive')),
    d.status === 'open' && d.known ? importLine(d.known.id) : null,
    h('div', { class: 'row foot' },
      openable ? h('button', { class: 'primary', disabled: busy, onclick: click(() => openDrive(d)) }, d.status === 'open' ? 'Show Profiles' : 'Open')
        : h('button', { disabled: busy, onclick: click(() => setupDrive(d)) }, 'Set Up This Drive'),
      d.network
        ? (d.status === 'open' ? h('button', { title: 'Stop using this drive', onclick: click((b) => withBusy(b, () => disconnectDrive(d))) }, 'Disconnect') : null)
        : h('button', { title: 'Stop and safely remove', disabled: busy, onclick: click((b) => withBusy(b, () => eject(d))) }, icon('eject'), 'Eject')));
  if (openable && !busy) card.addEventListener('click', () => openDrive(d));
  return card;
}

/** Goes to the drive's profiles, unless the user went somewhere else while it was opening. */
async function showOpened(known) {
  if (state.screen !== 'home') return toast(`${known.name} is ready.`);
  state.drive = known; state.editing = false;
  await loadProfiles();
}

async function openDrive(d, choice) {
  try {
    await showOpened(d.status === 'open' && d.known ? d.known : await pd.call('drives:open', d.fsUuid, choice));
  } catch (e) {
    if (d.network && e.code === 'AUTH') return networkLogin(d);
    if (e.code === 'ASK') return askBeforeOpening(d, e.info);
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
    const go = h('button', { class: 'primary' }, 'Set Up');
    const form = h('div', { class: 'form' });
    go.onclick = async () => {
      err.textContent = '';
      let visible = true;
      const progress = openingProgress({ ...d, status: 'starting', step: 0, message: 'Getting started…' }, true);
      const follow = (cards) => { const c = cards.find((x) => x.fsUuid === d.fsUuid); if (c && c.status === 'starting') progress.update(c); };
      drivesListeners.add(follow);
      b.onclose = () => { visible = false; drivesListeners.delete(follow); progress.stop(); };
      b.replaceChildren(h('div', { class: 'hero' }, driveArt(d.network, 'starting')),
        h('h3', { style: 'text-align:center' }, `Setting up ${name.value || 'your drive'}`), progress.el,
        h('p', { class: 'muted', style: 'margin:0;font-size:13px' }, 'The first time can take a few minutes. You can hide this window; the drive keeps being set up.'),
        h('div', { class: 'actions' }, h('button', { onclick: close }, 'Hide')));
      try {
        const known = await pd.call('drives:setup', d.fsUuid, name.value, prof.value || 'Me');
        close(); await showOpened(known);
      } catch (e) {
        if (!visible) return toast(`Setting up the drive failed. ${e.message}`, 10000);
        b.onclose(); b.onclose = null;
        err.textContent = e.message; go.textContent = 'Try Again'; b.replaceChildren(form);
      }
    };
    prof.addEventListener('keydown', (e) => { if (e.key === 'Enter') go.click(); });
    form.append(h('h3', {}, unfinished ? 'Finish Setting Up This Drive' : 'Set Up This Drive for Photos'),
      h('p', { class: 'muted', style: 'margin:0' }, unfinished ? 'The first setup stopped before it was finished. Name your profile to complete it.' : 'This creates a new, empty photo library on the drive. Files already on the drive are not touched.'),
      h('label', {}, 'Drive name', name), h('label', {}, 'First profile', prof), err,
      h('div', { class: 'actions' }, h('button', { onclick: close }, 'Cancel'), go));
    b.append(form);
  });
}

// ---------- profiles ----------
async function loadProfiles() {
  const drive = state.drive;
  state.screen = 'loading'; // not 'profiles' yet: nothing may draw the profiles before they are here
  app.replaceChildren(topBar('Drives', leaveProfiles, h('div', { class: 'title' }, drive.name)),
    h('div', { class: 'page' }, h('div', { class: 'who' }, h('h1', {}, 'Loading profiles…'), profileSkeleton(state.profilesOf === drive.id ? state.profiles.length : 4))));
  const still = () => state.screen === 'loading' && state.drive === drive;
  try {
    const profiles = await pd.call('profiles:list', drive.id);
    if (!still()) return;
    state.profiles = profiles; state.profilesOf = drive.id; renderProfiles(true);
  } catch (e) { if (still()) { toast(e.message, 8000); renderHome(); } }
}

function avatarEl(p, cls = 'avatar') {
  return h('div', { class: `${cls} c-${p.avatarColor || 'primary'}` }, p.avatar ? h('img', { src: p.avatar, alt: '' }) : initials(p.name));
}

function leaveProfiles() { state.editing = false; renderHome(); }

function renderProfiles(arriving) {
  state.screen = 'profiles';
  const tiles = h('div', { class: 'tiles' });
  for (const [i, p] of state.profiles.entries()) {
    const av = avatarEl(p);
    if (state.editing) av.append(h('div', { class: 'badge' }, icon('pencil')));
    tiles.append(h('button', { class: 'tile' + (arriving === true ? ' enter' : ''), style: `--i:${i}`, onclick: (e) => (state.editing ? editProfile(p) : openProfile(p, e.currentTarget)) },
      av, h('div', { class: 'tname' }, p.name), p.hasPin ? h('div', { class: 'lock' }, icon('lock'), 'PIN') : null));
  }
  if (state.editing) tiles.append(h('button', { class: 'tile', onclick: addProfile }, h('div', { class: 'avatar add' }, icon('plus')), h('div', { class: 'tname' }, 'Add Profile')));

  app.replaceChildren(
    topBar('Drives', leaveProfiles,
      h('div', { class: 'title' }, state.drive.name),
      h('div', { class: 'spacer' }),
      tool('pencil', 'Rename Drive', renameDrive),
      h('button', { class: 'glass phone-btn' + (window.phoneSharingOn ? ' on' : ''), onclick: () => connectPhone(null) }, phoneLabel()),
      tool('gear', 'Settings', renderSettings)),
    h('div', { class: 'page' }, h('div', { class: 'who' },
      h('h1', {}, state.editing ? 'Edit Profiles' : 'Who\'s Looking?'),
      tiles, importLine(state.drive.id),
      h('div', { style: 'margin-top:48px' },
        h('button', { onclick: () => { state.editing = !state.editing; renderProfiles(); } }, state.editing ? 'Done' : 'Edit Profiles')))));
}

function renameDrive() {
  modal((b, close) => {
    const name = h('input', { value: state.drive.name });
    b.append(h('h3', {}, 'Rename Drive'), h('label', {}, 'Name', name),
      h('div', { class: 'actions' }, h('button', { onclick: close }, 'Cancel'),
        h('button', { class: 'primary', onclick: async () => { await pd.call('drives:rename', state.drive.id, name.value); state.drive.name = name.value; close(); renderProfiles(); } }, 'Save')));
  });
}

function addProfile() {
  modal((b, close) => {
    const name = h('input', { placeholder: 'Name' }); const err = h('div', { class: 'err' });
    b.append(h('h3', {}, 'Add Profile'), h('p', { class: 'muted', style: 'margin:0' }, 'A new account with its own photos on this drive.'),
      h('label', {}, 'Name', name), err,
      h('div', { class: 'actions' }, h('button', { onclick: close }, 'Cancel'),
        h('button', { class: 'primary', onclick: (ev) => withBusy(ev.currentTarget, async () => {
          if (!name.value.trim()) return;
          try { await pd.call('profiles:add', state.drive.id, name.value); close(); await loadProfiles(); } catch (e) { err.textContent = e.message; }
        }) }, 'Add')));
  });
}

function editProfile(p) {
  modal((b, close) => {
    const name = h('input', { value: p.name });
    const err = h('div', { class: 'err' });
    const act = (fn) => (ev) => withBusy(ev.currentTarget, async () => { try { err.textContent = ''; await fn(); } catch (e) { err.textContent = e.message; } });
    const pinNew = h('input', { class: 'pin-input', type: 'password', inputmode: 'numeric', maxlength: 8, placeholder: p.hasPin ? 'new PIN' : '4–8 digits' });
    b.append(
      h('div', { class: 'row', style: 'gap:16px' }, avatarEl(p, 'avatar'), h('div', {},
        h('button', { onclick: act(async () => { if (await pd.call('profiles:pickAvatar', state.drive.id, p.id)) { close(); await loadProfiles(); } }) }, 'Change Picture'),
        p.avatar ? h('div', { style: 'margin-top:8px' }, h('button', { class: 'ghost', onclick: act(async () => { await pd.call('profiles:removeAvatar', state.drive.id, p.id); close(); await loadProfiles(); }) }, 'Remove Picture')) : null)),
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
      const go = h('button', { class: 'primary', onclick: () => ok() }, 'Open');
      const ok = () => (go.disabled ? null : withBusy(go, async () => {
        err.textContent = '';
        try { const opened = await pd.call('profiles:open', state.drive.id, p.id, pin.value); close(); resolve(opened); }
        catch (e) { err.textContent = e.code === 'PIN' ? 'Wrong PIN' : e.message; pin.value = ''; pin.focus(); }
      }));
      pin.addEventListener('keydown', (e) => { if (e.key === 'Enter') ok(); });
      b.append(h('div', { style: 'text-align:center' }, avatarEl(p)), h('h3', { style: 'text-align:center' }, `PIN for ${p.name}`), pin, err,
        h('div', { class: 'actions' }, h('button', { onclick: () => { close(); resolve(false); } }, 'Cancel'), go));
      b.firstChild.firstChild.style.margin = '0 auto';
    });
  });
}

async function openProfile(p, tile) {
  const wait = (on) => { if (tile) { tile.classList.toggle('loading', on); tile.parentElement?.classList.toggle('waiting', on); } };
  try {
    let opened;
    if (p.hasPin) { opened = await askPin(p); if (!opened) return; }
    else { wait(true); opened = await pd.call('profiles:open', state.drive.id, p.id); }
    state.current = p; state.screen = 'viewer';
    openGallery(p, opened.url);
  } catch (e) { wait(false); toast(e.message, 8000); }
}

/** Out of a profile, back to all of them. */
function leaveViewer() {
  closeGallery();
  pd.call('gallery:close');
  if (state.drive) loadProfiles(); else renderHome();
}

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
  const bar = topBar(back === renderProfiles ? 'Profiles' : 'Drives', back);
  app.replaceChildren(bar, h('div', { class: 'page settings' }, h('h1', {}, 'Settings'), [0, 1, 2].map((i) => h('div', { class: 'skeleton-block', style: `--i:${i}` }))));
  const s = await pd.call('settings:get');
  const current = await pd.call('settings:current').catch(() => null);
  if (!bar.isConnected) return; // the user already went back
  const inputs = [];

  const sections = SETTINGS_SCHEMA.map((sec) => h('section', {},
    h('h2', {}, sec.title), sec.hint ? h('p', { class: 'sub' }, sec.hint) : null,
    h('div', { class: 'group' }, sec.fields.map((f) => {
      const isStack = f.path.startsWith('@stack.');
      const val = isStack ? s.stack[f.path.slice(7)] : getPath(s.immich, f.path);
      const cur = current ? getPath(current, f.path) : undefined;
      let input;
      if (f.type === 'number') {
        input = h('input', { type: 'number', min: f.min, max: f.max, step: f.step || 1, value: val ?? '', placeholder: cur !== undefined ? `drive: ${cur}` : 'keep drive setting' });
      } else if (f.type === 'bool' && f.required) {
        input = h('button', { class: 'switch', role: 'switch', 'aria-checked': String(!!val), value: String(!!val), onclick: () => { input.value = String(input.value !== 'true'); input.setAttribute('aria-checked', input.value); } });
      } else {
        const opts = f.type === 'bool' ? [['true', 'On'], ['false', 'Off']] : f.options;
        input = h('select', {}, f.required ? null : h('option', { value: '' }, cur !== undefined ? `Keep drive setting (${cur})` : 'Keep drive setting'),
          ...opts.map(([v, l]) => h('option', { value: v, selected: String(val) === v }, l)));
      }
      input.setAttribute('aria-label', f.label);
      inputs.push({ f, input, isStack });
      return h('div', { class: 'field' }, h('div', {}, h('div', {}, f.label), f.hint ? h('div', { class: 'hint' }, f.hint) : null), input);
    }))));

  const status = h('span', { class: 'sub', role: 'status' });
  const save = h('button', { class: 'primary' }, 'Save');
  save.onclick = () => withBusy(save, async () => {
    const immich = {}; const stack = { ...s.stack };
    for (const { f, input, isStack } of inputs) {
      if (input.value === '') continue;
      let v = input.value;
      if (f.type === 'number') v = Number(v);
      else if (f.type === 'bool') v = v === 'true';
      if (isStack) stack[f.path.slice(7)] = v; else setPath(immich, f.path, v);
    }
    status.textContent = 'Saving…';
    try {
      const res = await pd.call('settings:set', immich, stack);
      status.textContent = res.length ? res.join(' · ') : 'Saved. It will be applied to each drive when you open it.';
    } catch (e) { status.textContent = e.message; }
  });

  bar.append(h('div', { class: 'spacer' }), h('div', { class: 'savebar' }, status, save));
  app.replaceChildren(bar, h('div', { class: 'page settings' },
    h('h1', {}, 'Settings'),
    h('p', { class: 'lead' }, 'These apply to every drive. You can change them with no drive plugged in; each drive gets them when it is opened.'),
    ...sections));
}

// ---------- keyboard ----------
document.addEventListener('keydown', (e) => {
  const m = document.getElementById('modal'), open = !m.classList.contains('hidden');
  if (e.key === 'Escape' && open && m.onclick) m.onclick({ target: m }); // the same as clicking beside the sheet
  if (e.key === ',' && (e.ctrlKey || e.metaKey) && !open && ['home', 'profiles'].includes(state.screen)) { e.preventDefault(); renderSettings(); }
});

// ---------- events ----------
// Above Immich the bar follows Immich's own light or dark setting; everywhere else, the computer's.
pd.on('viewer-theme', (theme) => { document.documentElement.dataset.theme = theme || ''; });
const drivesListeners = new Set(); // open windows that follow a drive's progress
pd.on('drives', (cards) => {
  state.drives = cards;
  cards.forEach(trackOpening);
  for (const fn of drivesListeners) fn(cards);
  if (state.screen === 'home') updateHome();
  openForUploads(cards);
});
pd.on('drive-lost', (id, network) => {
  if (window.phoneSharingOn) setPhoneButtons(false);
  if (state.drive && state.drive.id === id) {
    closeGallery(); state.drive = null; toast(network ? 'The network drive stopped answering.' : 'The drive was unplugged.'); renderHome();
  }
});
pd.on('view:closed', leaveViewer);

pd.call('drives:list').then((c) => { state.drives = c; if (state.screen === 'home') updateHome(); openForUploads(c); });
