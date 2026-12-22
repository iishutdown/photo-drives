/* global pd, icon, h, modal, state, avatarEl, toast, renderProfiles, withBusy */
'use strict';
// "Connect your phone": turns on sharing on the home network and shows a one-time QR code.
window.phoneSharingOn = false;
const phoneLabel = () => (window.phoneSharingOn ? [h('span', { class: 'live' }), 'Phone Sharing On'] : [icon('phone'), 'Connect Your Phone']);

function setPhoneButtons(on) {
  window.phoneSharingOn = on;
  const vb = document.getElementById('vb-phone');
  if (vb) { vb.classList.toggle('on', on); vb.replaceChildren(...phoneLabel()); }
  if (state.screen === 'profiles') renderProfiles();
}

pd.on('phone-state', (on) => setPhoneButtons(!!on));

async function connectPhone(preselect) {
  if (!state.drive) return toast('Open a drive first.');
  let info;
  try { info = await pd.call('phone:start', state.drive.id); setPhoneButtons(true); }
  catch (e) { return toast(e.message, 8000); }
  const profiles = state.profiles.length ? state.profiles : await pd.call('profiles:list', state.drive.id);
  let chosen = preselect ? profiles.find((p) => p.id === preselect.id) : (profiles.length === 1 ? profiles[0] : null);

  modal((b, close) => {
    let timer = null;
    b.onclose = () => clearInterval(timer);
    const render = async () => {
      clearInterval(timer);
      b.replaceChildren(h('h3', {}, 'Connect Your Phone'));
      if (!chosen) {
        b.append(h('p', { class: 'muted', style: 'margin:0' }, 'Whose photos will this phone open?'),
          h('div', { class: 'mini-tiles' }, ...profiles.map((p) =>
            h('button', { class: 'mini-tile', onclick: () => { chosen = p; render(); } }, avatarEl(p), h('span', {}, p.name)))),
          h('div', { class: 'actions' }, h('button', { class: 'danger', onclick: stop }, 'Stop Sharing'), h('button', { onclick: close }, 'Close')));
        return;
      }
      let link;
      try { link = await pd.call('phone:link', state.drive.id, chosen.id, chosen.name); }
      catch (e) { b.append(h('div', { class: 'err' }, e.message)); return; }
      const left = h('span', {});
      const tick = () => {
        const s = Math.max(0, Math.round((link.expires - Date.now()) / 1000));
        left.textContent = s ? `Code works once, for ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : 'Code expired';
        if (!s) { clearInterval(timer); render(); }
      };
      timer = setInterval(tick, 1000); tick();
      b.append(
        h('div', { class: 'row', style: 'justify-content:center' }, avatarEl(chosen, 'mini'), h('b', {}, chosen.name),
          profiles.length > 1 ? h('button', { class: 'ghost', onclick: () => { chosen = null; render(); } }, 'Change') : null),
        h('img', { class: 'qr', src: link.qr, alt: 'QR code' }),
        h('div', { class: 'muted', style: 'text-align:center;font-size:13px' }, left),
        h('p', { style: 'margin:0;text-align:center' }, 'Scan with your phone\'s camera. It opens Immich, already signed in. Tap ', h('b', {}, 'Upload'), ' to send photos.'),
        h('ul', { class: 'tips' },
          h('li', {}, 'The phone must be on the same Wi-Fi as this computer.'),
          h('li', {}, 'In the phone browser, use "Add to Home screen" to get an Immich icon for next time.'),
          h('li', {}, 'Phones stay signed in, but only work while this drive is open here with sharing on.'),
          h('li', {}, 'For automatic background backup, use the official Immich app: tap "Show Login for the Immich App" below.')),
        h('div', { class: 'qr-url' }, link.url),
        appSection(),
        h('div', { class: 'actions' },
          h('button', { class: 'danger', onclick: stop }, 'Stop Sharing'),
          h('button', { onclick: render }, 'New Code'),
          h('button', { class: 'primary', onclick: close }, 'Done')));
    };
    // login details for the official Immich phone app (backs up in the background)
    const appSection = () => {
      const box = h('div', { class: 'app-login' });
      const show = h('button', { onclick: () => withBusy(show, async () => {
        try {
          const l = await pd.call('phone:appLogin', state.drive.id, chosen.id);
          const pw = h('code', {}, '••••••••••••');
          let visible = false;
          const copy = (v) => h('button', { class: 'ghost small', onclick: () => { navigator.clipboard.writeText(v); toast('Copied'); } }, 'Copy');
          box.replaceChildren(
            h('div', { class: 'muted', style: 'font-size:13px' }, 'In the Immich app on the phone, enter:'),
            h('div', { class: 'kv' }, h('span', {}, 'Server URL'), h('code', {}, l.server), copy(l.server)),
            h('div', { class: 'kv' }, h('span', {}, 'Email'), h('code', {}, l.email), copy(l.email)),
            h('div', { class: 'kv' }, h('span', {}, 'Password'), pw,
              h('button', { class: 'ghost small', onclick: (e) => { visible = !visible; pw.textContent = visible ? l.password : '••••••••••••'; e.target.textContent = visible ? 'Hide' : 'Show'; } }, 'Show'),
              copy(l.password)),
            h('div', { class: 'muted', style: 'font-size:12px' }, 'For background backup, turn on "Keep phone access on" in Settings.'));
        } catch (e) { toast(e.message, 8000); }
      }) }, 'Show Login for the Immich App');
      box.append(show);
      return box;
    };
    const stop = async () => { await pd.call('phone:stop'); setPhoneButtons(false); close(); toast('Phone sharing is off. Phones can\'t reach this computer now.'); };
    render();
  });
}
