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
  photo: '<rect x="4" y="5" width="16" height="14" rx="3"/><circle cx="9" cy="10" r="1.6"/><path d="m5 17 4.500-4 3 2.600 3-3.100 4 4"/>',
  heart: '<path d="M12 19s-7.200-4.300-7.200-9.200A3.900 3.900 0 0 1 12 7.600a3.900 3.900 0 0 1 7.200 2.200C19.200 14.700 12 19 12 19z"/>',
  heartFull: '<path fill="currentColor" d="M12 19s-7.200-4.300-7.200-9.200A3.900 3.900 0 0 1 12 7.600a3.900 3.900 0 0 1 7.200 2.200C19.200 14.700 12 19 12 19z"/>',
  video: '<rect x="3.500" y="6.500" width="12" height="11" rx="2.800"/><path d="m15.500 11 5-2.800v7.600l-5-2.800"/>',
  map: '<path d="m4 6.800 5.300-2 5.400 2 5.300-2v12.400l-5.300 2-5.400-2-5.300 2zM9.300 4.800v12.400M14.700 6.800v12.400"/>',
  pin: '<path d="M12 20s6-5.200 6-9.800a6 6 0 0 0-12 0C6 14.800 12 20 12 20z"/><circle cx="12" cy="10.200" r="2.100"/>',
  person: '<circle cx="12" cy="8.600" r="3.600"/><path d="M5 19.200c.6-3.600 3.400-5.400 7-5.400s6.400 1.800 7 5.400"/>',
  album: '<rect x="4" y="8" width="16" height="11.500" rx="2.800"/><path d="M6.500 5.300h11"/>',
  albumAdd: '<rect x="4" y="8" width="16" height="11.500" rx="2.800"/><path d="M6.500 5.300h11M12 11v5.500M9.250 13.750h5.500"/>',
  archive: '<rect x="4" y="5" width="16" height="4.500" rx="1.600"/><path d="M5.500 9.500v7A2.500 2.500 0 0 0 8 19h8a2.500 2.500 0 0 0 2.500-2.500v-7M10 13h4"/>',
  trash: '<path d="M5 7.300h14M9.500 7V5.200h5V7M6.800 7.500l.8 10.200a2 2 0 0 0 2 1.800h4.800a2 2 0 0 0 2-1.800l.8-10.200M10.300 11v5M13.700 11v5"/>',
  share: '<circle cx="9" cy="9" r="3"/><path d="M3.500 18c.5-2.900 2.600-4.300 5.500-4.300s5 1.400 5.500 4.300M15 6.300a3 3 0 0 1 0 5.400M17 14.300c1.900.6 3.100 1.800 3.500 3.700"/>',
  tools: '<rect x="4.500" y="4.500" width="6" height="6" rx="1.700"/><rect x="13.500" y="4.500" width="6" height="6" rx="1.700"/><rect x="4.500" y="13.500" width="6" height="6" rx="1.700"/><rect x="13.500" y="13.500" width="6" height="6" rx="1.700"/>',
  search: '<circle cx="10.800" cy="10.800" r="5.600"/><path d="m15 15 4.500 4.500"/>',
  info: '<circle cx="12" cy="12" r="8"/><path d="M12 11.200v4.600M12 8.200v.1"/>',
  more: '<path stroke-width="2.600" d="M6.200 12h.01M12 12h.01M17.800 12h.01"/>',
  play: '<path d="M8 5.800v12.400l10-6.200z"/>',
  live: '<circle cx="12" cy="12" r="2.600"/><circle cx="12" cy="12" r="5.600"/><circle cx="12" cy="12" r="8.500" stroke-dasharray=".1 3.240"/>',
  stack: '<rect x="4.500" y="9" width="12" height="10.500" rx="2.500"/><path d="M8 6.200h8.200a3 3 0 0 1 3 3v7"/>',
  calendar: '<rect x="4.500" y="6" width="15" height="13.500" rx="2.800"/><path d="M4.500 10.300h15M8.500 4v3.500M15.500 4v3.500"/>',
  camera: '<path d="M8.300 7.500 9.600 5.300h4.800l1.300 2.200h1.800a2.500 2.500 0 0 1 2.500 2.500v6a2.500 2.500 0 0 1-2.500 2.500h-11A2.500 2.500 0 0 1 4 16v-6a2.500 2.500 0 0 1 2.500-2.500z"/><circle cx="12" cy="12.700" r="3"/>',
  file: '<path d="M13.500 4H8a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V8.500zM13.500 4v4.500H18"/>',
  sliders: '<path d="M5 8.500h7M16.500 8.500H19M5 15.500h2.500M12 15.500h7"/><circle cx="14.200" cy="8.500" r="2.200"/><circle cx="9.800" cy="15.500" r="2.200"/>',
  minus: '<path d="M6 12h12"/>',
  upload: '<path d="M12 15V5M8.500 8.200 12 4.700l3.500 3.500M4.500 14v3.500a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V14"/>',
  computer: '<rect x="4.500" y="5" width="15" height="10.500" rx="2"/><path d="M2.800 19h18.400"/>',
  globe: '<circle cx="12" cy="12" r="8"/><path d="M4 12h16M12 4c5 5 5 11 0 16M12 4c-5 5-5 11 0 16"/>',
  network: '<rect x="4" y="13" width="16" height="6" rx="2"/><path d="M7.500 16h.01M8 9.500a5.700 5.700 0 0 1 8 0M5.500 7a9.200 9.200 0 0 1 13 0"/>',
  folder: '<path d="M4 8a2 2 0 0 1 2-2h3.500l2 2H18a2 2 0 0 1 2 2v6.500a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/>',
  sidebar: '<rect x="4" y="5.500" width="16" height="13" rx="3"/><path d="M9.700 5.500v13"/>',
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
