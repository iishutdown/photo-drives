/* global svg */
'use strict';
// The app's symbols: one set, drawn on a 24 px grid with the same line, so they match the text beside them.
const LINE = 'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';
const SYMBOLS = {
  back: '<path d="M14.5 5.5 8 12l6.5 6.5"/>',
  plus: '<path d="M12 5.5v13M5.5 12h13"/>',
  close: '<path d="m7 7 10 10M17 7 7 17"/>',
  gear: '<circle cx="12" cy="12" r="2.9"/><path d="M10.4 3.5h3.2l.5 2.3 1.6.9 2.2-.8 1.6 2.8-1.7 1.6v1.8l1.7 1.6-1.6 2.8-2.2-.8-1.6.9-.5 2.3h-3.2l-.5-2.3-1.6-.9-2.2.8-1.6-2.8 1.7-1.6v-1.8L4.5 8.7l1.6-2.8 2.2.8 1.6-.9z"/>',
  eject: '<path d="M12 5.5 5.5 14h13zM5.5 18h13"/>',
  pencil: '<path d="M5 19l.9-3.8L16.2 4.9a1.6 1.6 0 0 1 2.3 0l.6.6a1.6 1.6 0 0 1 0 2.3L8.8 18.1z"/>',
  tray: '<path d="M12 4v9M8.5 9.8 12 13.3l3.5-3.5M4.5 14v3.5a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V14"/>',
  phone: '<rect x="7" y="3" width="10" height="18" rx="2.6"/><path d="M10.8 18.2h2.4"/>',
  lock: '<rect x="5.8" y="10.5" width="12.4" height="9" rx="2.4"/><path d="M8.6 10.5V8a3.4 3.4 0 0 1 6.8 0v2.5"/>',
  again: '<path d="M19 12a7 7 0 1 1-2.2-5.1M19 4.5v3.7h-3.7"/>',
  check: '<path d="m6 12.6 4 4L18.2 8"/>',
  wait: '<circle cx="12" cy="12" r="6.5"/>',
  notice: '<path d="M12 6.5v7M12 17.2v.1"/>',
  forward: '<path d="M9.5 5.5 16 12l-6.5 6.5"/>',
};
const icon = (name) => svg(`<svg class="sym" ${LINE}>${SYMBOLS[name]}</svg>`);

/**
 * A photo drive as the object it is: a small case you can hold, with its light on the front.
 * The light follows the drive's state (style.css), and the card always says the same in words.
 */
function driveArt(network, status = 'idle', cls = 'art') {
  return svg(`<svg class="${cls} ${status}" viewBox="0 0 120 96" fill="none" aria-hidden="true">
    ${network ? '<path class="wave" d="M45 15a21 21 0 0 1 30 0M51 21.5a12.5 12.5 0 0 1 18 0" stroke-width="3" stroke-linecap="round"/>' : '<path class="cable" d="M20 72H9q-7 0-7 7v14" stroke-width="3.5" stroke-linecap="round"/>'}
    <path class="top" d="M29 28h62a9 9 0 0 1 8.6 6.400L107 60H13l7.400-25.6A9 9 0 0 1 29 28Z"/>
    <rect class="front" x="13" y="56" width="94" height="30" rx="9"/>
    <path class="edge" d="M22 57h76" stroke-width="1.2" stroke-linecap="round"/>
    <path class="slot" d="M26 71h34" stroke-width="3" stroke-linecap="round"/>
    <circle class="led" cx="93" cy="71" r="3.6"/>
  </svg>`);
}
