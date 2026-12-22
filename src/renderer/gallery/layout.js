'use strict';
// Where every photo of a section goes: rows of even width, days one after another, short days sharing a line.
// Only arithmetic, no page needed, so it runs in the tests too.
const GAP = 3, DAY_GAP = 22, DAY_HEAD = 38, MONTH_HEAD = 58, SECTION_END = 22;
const shape = (a) => Math.min(2.6, Math.max(.5, a.ratio));

/** Splits photos into rows that fill `width`; the last row keeps the wanted height. */
function rowsOf(assets, width, height) {
  const rows = []; let row = [], sum = 0;
  const close = (full) => {
    const free = width - GAP * (row.length - 1);
    const h = full ? free / sum : Math.min(height, free / sum);
    let x = 0;
    rows.push({ h, items: row.map((a) => { const w = shape(a) * h, it = { a, x, w }; x += w + GAP; return it; }), w: x - GAP });
    row = []; sum = 0;
  };
  for (const a of assets) {
    const wider = (sum + shape(a)) * height + GAP * row.length;
    // one photo too many: end the row before it when that is closer to the wanted height
    if (row.length && wider > width && wider - width > width - (sum * height + GAP * (row.length - 1))
      && (width - GAP * (row.length - 1)) / sum < height * 1.35) close(true);
    row.push(a); sum += shape(a);
    if (sum * height + GAP * (row.length - 1) >= width) close(true);
  }
  if (row.length) close(false);
  return rows;
}

/** { height, rows: [{ y, h, items: [{ a, x, w }] }], heads: [{ x, y, w, assets }] }, counted from the top of the section */
function layoutSection(assets, width, rowHeight, { days = true, top = MONTH_HEAD } = {}) {
  if (!assets.length) return { height: 0, rows: [], heads: [] };
  const out = { height: 0, rows: [], heads: [] };
  let y = top;
  if (!days) {
    for (const r of rowsOf(assets, width, rowHeight)) { out.rows.push({ y, h: r.h, items: r.items }); y += r.h + GAP; }
    return { ...out, height: y - GAP + SECTION_END };
  }
  const groups = [];
  for (const a of assets) {
    const day = Math.floor(a.time / 86400000), last = groups[groups.length - 1];
    if (last && last.day === day) last.assets.push(a); else groups.push({ day, assets: [a] });
  }
  let line = null; // the line that short days share: { x, y, h }
  const endLine = () => { if (line) { y = line.y + DAY_HEAD + line.h + SECTION_END; line = null; } };
  for (const g of groups) {
    const natural = g.assets.reduce((n, a) => n + shape(a) * rowHeight, 0) + GAP * (g.assets.length - 1);
    const least = Math.max(natural, Math.min(width, 170)); // room for the date
    if (line && line.x + least > width) endLine();
    if (natural <= width) {
      line ||= { x: 0, y, h: rowHeight };
      let x = line.x;
      out.heads.push({ x, y: line.y, w: least, assets: g.assets });
      const items = g.assets.map((a) => { const w = shape(a) * rowHeight, it = { a, x, w }; x += w + GAP; return it; });
      out.rows.push({ y: line.y + DAY_HEAD, h: rowHeight, items });
      line.x += least + DAY_GAP;
    } else {
      endLine();
      out.heads.push({ x: 0, y, w: width, assets: g.assets });
      y += DAY_HEAD;
      for (const r of rowsOf(g.assets, width, rowHeight)) { out.rows.push({ y, h: r.h, items: r.items }); y += r.h + GAP; }
      y += SECTION_END - GAP;
    }
  }
  endLine();
  out.height = y;
  return out;
}

/** A guess for a month that is not loaded yet; it is corrected when the month arrives. */
function guessHeight(count, width, rowHeight, days) {
  const perRow = Math.max(1, width / (rowHeight * 1.3));
  const rows = Math.ceil(count / perRow), dayLines = days ? Math.ceil(Math.min(30, count / 6) / 1.6) : 0;
  return MONTH_HEAD + rows * (rowHeight + GAP) + dayLines * (DAY_HEAD + SECTION_END);
}

if (typeof module !== 'undefined') module.exports = { rowsOf, layoutSection, guessHeight, shape, GAP };
