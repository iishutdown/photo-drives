/* global h, svg */
'use strict';
// Loading animations: the step-by-step progress of opening a drive, busy buttons and placeholders.

/** Same order as STEP in main/stack.ts. */
const OPEN_STEPS = ['Connect to the drive', 'Get Immich ready', 'Prepare the database', 'Start Immich', 'Load the profiles'];
/** Roughly how long each step takes, in seconds: only used to keep the bar moving inside a step. */
const STEP_PACE = [4, 20, 15, 30, 6];

const fmtTime = (s) => (s < 60 ? `${s}s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')}s`);

/** Bar position (0-100). Inside a step it slows down as it gets closer to the next one, and never reaches it. */
function openPercent(step, secondsInStep) {
  const i = Math.max(0, Math.min(step || 0, OPEN_STEPS.length - 1));
  return ((i + 0.92 * (1 - Math.exp(-secondsInStep / STEP_PACE[i]))) / OPEN_STEPS.length) * 100;
}

// When each drive started opening, kept here so the time survives switching screens.
const openTimes = new Map(); // fsUuid -> { t0, step, stepT0 }
function trackOpening(d) {
  if (d.status !== 'starting') { openTimes.delete(d.fsUuid); return null; }
  const now = Date.now();
  let t = openTimes.get(d.fsUuid);
  if (!t) openTimes.set(d.fsUuid, t = { t0: now, step: d.step || 0, stepT0: now });
  if (t.step !== (d.step || 0)) { t.step = d.step || 0; t.stepT0 = now; }
  return t;
}

/**
 * Live progress of a drive that is opening. `full` also lists the steps.
 * Call update(card) with each new state; the elements stay in place so the animations never restart.
 */
function openingProgress(d, full) {
  const fill = h('div', { class: 'fill' });
  const bar = h('div', { class: 'progress', role: 'progressbar', 'aria-label': 'Opening the drive', 'aria-valuemin': 0, 'aria-valuemax': 100 }, fill);
  const text = h('span', { class: 'ptext', 'aria-live': 'polite' });
  const time = h('span', { class: 'ptime' });
  const steps = full ? OPEN_STEPS.map((s) => h('li', {}, h('span', { class: 'dot' }), s)) : [];
  const el = h('div', { class: 'opening' + (full ? ' full' : '') },
    full ? h('ol', { class: 'steps' }, ...steps) : null, bar,
    h('div', { class: 'pline' }, text, time));
  let card = d;
  const draw = () => {
    const t = trackOpening(card);
    if (!t) return;
    const now = Date.now();
    const pct = openPercent(t.step, (now - t.stepT0) / 1000);
    fill.style.width = `${pct}%`; bar.setAttribute('aria-valuenow', Math.round(pct));
    time.textContent = fmtTime(Math.floor((now - t.t0) / 1000));
    steps.forEach((li, i) => { li.className = i < t.step ? 'done' : i === t.step ? 'now' : ''; });
  };
  const update = (next) => { card = next; if (text.textContent !== next.message) text.textContent = next.message; draw(); };
  update(d);
  const timer = setInterval(() => { if (el.isConnected) draw(); else if (el.dataset.shown) clearInterval(timer); }, 500);
  requestAnimationFrame(() => { el.dataset.shown = '1'; });
  return { el, update, stop: () => clearInterval(timer) };
}

/** Runs `work` with a spinner inside the button, so a click always shows that something is happening. */
async function withBusy(button, work) {
  const spin = h('span', { class: 'spinner' });
  button.disabled = true; button.classList.add('busy'); button.prepend(spin);
  try { return await work(); }
  finally { spin.remove(); button.classList.remove('busy'); button.disabled = false; }
}

/** Grey shimmering stand-ins for profile tiles while they load. */
function profileSkeleton(n = 4) {
  return h('div', { class: 'tiles', 'aria-hidden': 'true' }, Array.from({ length: n }, (_, i) =>
    h('div', { class: 'tile skeleton', style: `--i:${i}` }, h('div', { class: 'avatar' }), h('div', { class: 'line' }))));
}

/** A radar sweep, for searching the network or waiting for a drive. */
function searching(icon, text) {
  return h('div', { class: 'searching', role: 'status' }, h('div', { class: 'radar' }, svg(icon)), h('div', { class: 'muted' }, text));
}
