// Reads a hauling contract from OCR'd mobiGlas text (ocr.mjs, Tesseract) and attaches it to an accepted contract.
// Game.log often has only the objective markers, so the scan supplies the cargo, the SCU and the place names.
import { matchName, norm } from './wiki.mjs';

const KEYWORD = /\b(Deliver|Collect|Pick\s*up|Pickup)\b/i;

// lines: [{ text, x, y, w, h }] from ocr.mjs (screen pixels). Objectives wrap onto indented continuation lines; a word split by a
// hyphen at the line end ("HDPC-" + "Farnesway.") is joined without a space.
export function objectiveTexts(lines) {
  const sorted = [...lines].filter(l => l && l.text).sort((a, b) => a.y - b.y || a.x - b.x);
  const used = new Set(), out = [];
  for (const start of sorted) {
    if (used.has(start) || !KEYWORD.test(start.text)) continue;
    used.add(start);
    let text = start.text.replace(/^[^A-Za-z]*\b[Oo0]\s+(?=[A-Z])/, '').replace(/^[^A-Za-z]+/, '');
    let last = start;
    for (;;) {
      const next = sorted.find(l => !used.has(l) && l.y > last.y && l.y - (last.y + last.h) < last.h * 1.6
        && l.x >= start.x - 4 && l.x <= start.x + Math.max(60, start.w * 0.5) && !KEYWORD.test(l.text));
      if (!next) break;
      used.add(next);
      text = /-$/.test(text) ? text + next.text : `${text} ${next.text}`;
      last = next;
    }
    out.push({ text: text.replace(/\s+/g, ' ').trim(), x: start.x, y: start.y });
  }
  return out;
}

// The contract title is the large text of the contract page (at least 1.5× the usual line height), joined.
export function titleText(lines) {
  const heights = lines.map(l => l.h).sort((a, b) => a - b);
  const median = heights[heights.length >> 1] || 0;
  const big = lines.filter(l => l.h >= median * 1.6 && /[a-z]/.test(l.text) && l.text.length > 2).sort((a, b) => a.y - b.y);
  if (!big.length) return null;
  const first = big[0], parts = [first.text];
  for (const l of big.slice(1)) if (Math.abs(l.x - first.x) < 30 && l.y - first.y < first.h * 4) parts.push(l.text);
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

const clean = s => String(s || '').replace(/[.:;,]+$/, '').trim();
const num = s => Number(String(s).replace(/[Oo]/g, '0').replace(/[lI|]/g, '1'));

// → { title, maxBox, deliveries: [{ done, total, unit, cargo, cargoRaw, to, toRaw }], collects: [{ cargo, from, fromRaw }] }
export function parseScan(lines, { places = [], commodities = [] } = {}) {
  const placeNames = places.filter(p => p.type !== 'Star');
  const cargoName = raw => {
    const hit = commodities.length ? matchName(clean(raw), commodities, { min: 0.7 }) : null;
    return hit ? hit.name : clean(raw);
  };
  const placeName = raw => {
    const hit = placeNames.length ? matchName(clean(raw), placeNames, { min: 0.75 }) : null;
    return { name: hit ? hit.name : clean(raw).replace(/\s+(above|on|at|near|orbiting|in)\s+.*$/i, ''), known: !!hit };
  };
  const deliveries = [], collects = [];
  for (const { text } of objectiveTexts(lines)) {
    let m = /Deliver\s+([\dOolI|]+)\s*[\/lI|]\s*([\dOolI|]+)\s+(?:(SC\S{0,2})\s+(?:of\s+)?(.+?)|(Cargo\s+Boxes?)(?:\s+of\s+(.+?))?)\s+to\s+(.+)$/i.exec(text);
    if (m) {
      const to = placeName(m[7]);
      const raw = m[4] || m[6] || null;
      deliveries.push({ done: num(m[1]), total: num(m[2]), unit: m[5] ? 'boxes' : 'SCU', cargo: raw ? cargoName(raw) : null, cargoRaw: raw, to: to.name, toKnown: to.known, toRaw: clean(m[7]), from: null });
      continue;
    }
    m = /(?:Collect|Pick\s*up|Pickup)\s+(.+?)\s+from\s+(.+)$/i.exec(text);
    if (m) {
      const from = placeName(m[2]);
      collects.push({ cargo: cargoName(m[1]), from: from.name, fromKnown: from.known, fromRaw: clean(m[2]) });
    }
  }
  // Pair each delivery with the pickup of the same cargo (or the only pickup).
  for (const d of deliveries) {
    const same = collects.filter(c => norm(c.cargo) === norm(d.cargo));
    const c = same.length === 1 ? same[0] : collects.length === 1 ? collects[0] : null;
    d.from = c ? c.from : null;
  }
  const box = lines.map(l => /containers up to (\d+) SCU/i.exec(l.text)).find(Boolean);
  return { title: titleText(lines), deliveries, collects, maxBox: box ? Number(box[1]) : null };
}

const sim = (a, b) => (a && b ? matchName(a, [b], { min: 0 })?.score || 0 : 0);

// contracts: [{ id, title, drops: [placeName], count }] (from the current plan). Picks the contract the scan is of:
// title similarity counts most, then how well the drop-off places match, then the number of drop-offs.
export function attachScan(scan, contracts) {
  if (!scan.deliveries.length) return null;
  let best = null;
  for (const c of contracts) {
    const places = scan.deliveries.map(d => Math.max(0, ...c.drops.map(p => sim(d.to, p))));
    const placeScore = places.reduce((s, x) => s + x, 0) / places.length;
    const titleScore = scan.title && c.title ? sim(scan.title, c.title) : 0;
    const countScore = c.count === scan.deliveries.length ? 1 : 0;
    const score = titleScore * 2 + placeScore * 1.5 + countScore * 0.5;
    if (!best || score > best.score) best = { id: c.id, score, placeScore, titleScore };
  }
  return best && (best.titleScore > 0.8 || best.placeScore > 0.75) ? best : null;
}
