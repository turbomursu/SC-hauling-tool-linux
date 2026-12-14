// Reads the screen Star Citizen is on (or an image file) with Tesseract OCR and returns its text lines:
// [{ text, x, y, w, h }] in screen pixels, one entry per line. Used by the hauling planner's mobiGlas scan (scan.mjs).
// Read-only: it takes a screenshot and nothing else. The screenshot goes into a temporary folder that is removed again.
//
// Screenshot tools, by session: Wayland → grim (the output the game is on when sway or Hyprland can tell it, else all
// outputs), spectacle (KDE), gnome-screenshot; X11 → maim, import (ImageMagick), scrot, cropped to the game window when
// xdotool finds it. The image is enlarged first (ImageMagick), which makes the small mobiGlas font readable; it is also
// turned to grey and inverted, because Tesseract reads dark text on a light background best and the mobiGlas is the
// opposite. Without ImageMagick the screenshot goes to Tesseract as it is.
//
// Tesseract runs with --psm 11 ("sparse text"): a mobiGlas page is a UI, not a document. Its text sits in separate
// panels, boxes and buttons with icons in between, and the page-layout analysis of --psm 3 tends to drop such text or
// merge neighbouring panels into one column. Sparse text finds every piece of text wherever it is, and still reports
// the words of one line under one block/paragraph/line number, which is all scan.mjs needs (it puts wrapped lines
// back together by their positions).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';

/** @typedef {{ text: string, x: number, y: number, w: number, h: number }} OcrLine */

const CONTROL = /[\u0000-\u001f\u007f]/g;

/**
 * Tesseract TSV output → text lines. Words are grouped by page/block/paragraph/line number, their text joined with
 * spaces and their boxes united; coordinates are divided by `scale` (how much the image was enlarged) and rounded.
 * @param {string} tsv
 * @param {number} [scale]
 * @returns {OcrLine[]}
 */
export function parseTesseractTsv(tsv, scale = 1) {
  const rows = String(tsv || '').split(/\r?\n/);
  const header = rows.shift()?.split('\t') || [];
  const col = name => header.indexOf(name);
  const C = { level: col('level'), page: col('page_num'), block: col('block_num'), par: col('par_num'), line: col('line_num'),
    left: col('left'), top: col('top'), width: col('width'), height: col('height'), text: col('text') };
  if (Object.values(C).some(i => i < 0)) throw new Error('Unexpected Tesseract output (no TSV header)');
  /** @type {Map<string, { words: string[], x1: number, y1: number, x2: number, y2: number }>} */
  const lines = new Map();
  for (const row of rows) {
    if (!row) continue;
    const f = row.split('\t');
    if (Number(f[C.level]) !== 5) continue; // 5 = word; the other levels are the page, blocks, paragraphs and lines
    const word = f.slice(C.text).join(' ').replace(CONTROL, '').trim(); // text is the last column
    if (!word) continue;
    const x = Number(f[C.left]), y = Number(f[C.top]), w = Number(f[C.width]), h = Number(f[C.height]);
    if (![x, y, w, h].every(Number.isFinite)) continue;
    const key = [f[C.page], f[C.block], f[C.par], f[C.line]].join('/');
    const line = lines.get(key);
    if (!line) { lines.set(key, { words: [word], x1: x, y1: y, x2: x + w, y2: y + h }); continue; }
    line.words.push(word);
    line.x1 = Math.min(line.x1, x); line.y1 = Math.min(line.y1, y);
    line.x2 = Math.max(line.x2, x + w); line.y2 = Math.max(line.y2, y + h);
  }
  const s = scale > 0 ? scale : 1;
  return [...lines.values()]
    .map(l => ({ text: l.words.join(' ').replace(/\s+/g, ' ').trim(), x: Math.round(l.x1 / s), y: Math.round(l.y1 / s),
      w: Math.round((l.x2 - l.x1) / s), h: Math.round((l.y2 - l.y1) / s) }))
    .filter(l => l.text);
}

/** The executable `name` on PATH, or null. @param {string} name @param {NodeJS.ProcessEnv} env */
export function findTool(name, env = process.env) {
  for (const dir of String(env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    const file = path.join(dir, name);
    try { fs.accessSync(file, fs.constants.X_OK); if (fs.statSync(file).isFile()) return file; } catch { /* not here */ }
  }
  return null;
}

/**
 * @param {string} file @param {string[]} args
 * @param {{ env: NodeJS.ProcessEnv, timeout: number, maxBuffer?: number }} opts
 * @returns {Promise<string>}
 */
function run(file, args, { env, timeout, maxBuffer = 1 << 24 }) {
  return new Promise((res, rej) => execFile(file, args, { env, timeout: Math.max(1000, timeout), maxBuffer, encoding: 'utf8' },
    (e, so, se) => {
      if (!e) return res(so);
      const why = e.killed ? 'timed out' : String(se || e.message).trim().split(/\r?\n/)[0];
      rej(new Error(`${path.basename(file)}: ${why}`));
    }));
}

/** @param {NodeJS.ProcessEnv} env @returns {'wayland' | 'x11' | null} */
export function sessionType(env = process.env) {
  const t = String(env.XDG_SESSION_TYPE || '').toLowerCase();
  if (t === 'wayland' || (t !== 'x11' && env.WAYLAND_DISPLAY)) return 'wayland';
  if (t === 'x11' || env.DISPLAY) return 'x11';
  return null;
}

const GAME_NAME = /^Star Citizen/;

/**
 * The Wayland output the game window is on, when the compositor can tell (sway, Hyprland); else null.
 * @param {NodeJS.ProcessEnv} env @param {() => number} left
 */
async function gameOutput(env, left) {
  const sway = findTool('swaymsg', env);
  if (sway) {
    try {
      const tree = JSON.parse(await run(sway, ['-t', 'get_tree'], { env, timeout: Math.min(5000, left()) }));
      /** @param {any} n @param {string} out @returns {string | null} */
      const find = (n, out) => {
        const o = n.type === 'output' ? n.name : out;
        if (GAME_NAME.test(n.name || '') && (n.pid || n.window)) return o;
        for (const c of [...(n.nodes || []), ...(n.floating_nodes || [])]) { const hit = find(c, o); if (hit) return hit; }
        return null;
      };
      const hit = find(tree, null);
      if (hit && hit !== '__i3') return hit;
    } catch { /* not sway, or no game window */ }
  }
  const hypr = findTool('hyprctl', env);
  if (hypr) {
    try {
      const clients = JSON.parse(await run(hypr, ['clients', '-j'], { env, timeout: Math.min(5000, left()) }));
      const game = clients.find(c => GAME_NAME.test(c.title || '') || /starcitizen\.exe/i.test(c.class || ''));
      if (game) {
        const monitors = JSON.parse(await run(hypr, ['monitors', '-j'], { env, timeout: Math.min(5000, left()) }));
        const m = monitors.find(mon => mon.id === game.monitor);
        if (m?.name) return m.name;
      }
    } catch { /* not Hyprland, or no game window */ }
  }
  return null;
}

/**
 * The game window's geometry on X11 (xdotool), or null. The largest visible window whose class is starcitizen.exe
 * or whose title starts with "Star Citizen" (a browser tab "… Star Citizen …" does not count).
 * @param {NodeJS.ProcessEnv} env @param {() => number} left
 * @returns {Promise<{ x: number, y: number, w: number, h: number } | null>}
 */
async function gameWindow(env, left) {
  const xdo = findTool('xdotool', env);
  if (!xdo) return null;
  const ids = new Set();
  for (const args of [['search', '--onlyvisible', '--class', 'starcitizen.exe'], ['search', '--onlyvisible', '--name', '^Star Citizen']]) {
    try { for (const id of (await run(xdo, args, { env, timeout: Math.min(5000, left()) })).split(/\s+/)) if (id) ids.add(id); }
    catch { /* nothing found: xdotool exits with 1 */ }
  }
  let best = null;
  for (const id of ids) {
    try {
      const out = await run(xdo, ['getwindowgeometry', '--shell', id], { env, timeout: Math.min(5000, left()) });
      const v = Object.fromEntries(out.split(/\r?\n/).map(l => l.split('=')).filter(p => p.length === 2));
      const g = { x: Number(v.X), y: Number(v.Y), w: Number(v.WIDTH), h: Number(v.HEIGHT) };
      if (Object.values(g).every(Number.isFinite) && g.w > 200 && g.h > 200 && (!best || g.w * g.h > best.w * best.h)) best = g;
    } catch { /* window gone */ }
  }
  if (best) { best.x = Math.max(0, best.x); best.y = Math.max(0, best.y); }
  return best;
}

const INSTALL_SCREENSHOT = 'Install grim (Wayland: sway, Hyprland and other wlroots desktops), spectacle (KDE) or gnome-screenshot (GNOME); '
  + 'on X11 install maim (or ImageMagick or scrot), and xdotool to find the game window.';

/**
 * Takes a screenshot of the screen the game is on into `file`. Throws when no tool is installed or every tool fails.
 * @param {string} file @param {NodeJS.ProcessEnv} env @param {() => number} left
 */
async function screenshot(file, env, left) {
  const session = sessionType(env);
  /** @type {{ tool: string, args: () => Promise<string[]> }[]} */
  const wayland = [
    { tool: 'grim', args: async () => { const o = await gameOutput(env, left); return o ? ['-o', o, file] : [file]; } },
    { tool: 'spectacle', args: async () => ['-b', '-n', '-f', '-o', file] },
    { tool: 'gnome-screenshot', args: async () => ['-f', file] },
  ];
  /** @type {{ x: number, y: number, w: number, h: number } | null | undefined} */
  let win;
  const geometry = async () => (win === undefined ? (win = await gameWindow(env, left)) : win);
  const x11 = [
    { tool: 'maim', args: async () => { const g = await geometry(); return g ? ['-g', `${g.w}x${g.h}+${g.x}+${g.y}`, file] : [file]; } },
    { tool: 'import', args: async () => { const g = await geometry(); return ['-window', 'root', ...(g ? ['-crop', `${g.w}x${g.h}+${g.x}+${g.y}`, '+repage'] : []), file]; } },
    { tool: 'scrot', args: async () => { const g = await geometry(); return ['-o', ...(g ? ['-a', `${g.x},${g.y},${g.w},${g.h}`] : []), file]; } },
  ];
  const tools = session === 'wayland' ? wayland : session === 'x11' ? x11 : [...wayland, ...x11];
  const errors = [];
  for (const t of tools) {
    const exe = findTool(t.tool, env);
    if (!exe) continue;
    try {
      fs.rmSync(file, { force: true });
      await run(exe, await t.args(), { env, timeout: Math.min(20000, left()) });
      if (fs.existsSync(file) && fs.statSync(file).size > 0) return;
      errors.push(`${t.tool}: wrote no image`);
    } catch (e) { errors.push(e.message); }
  }
  if (!errors.length) {
    throw new Error(`No screenshot tool found for the ${session || 'graphical'} session (tried ${tools.map(t => t.tool).join(', ')}). ${INSTALL_SCREENSHOT}`);
  }
  throw new Error(`Screenshot failed (${errors.join('; ')})`);
}

/**
 * OCRs the screen Star Citizen is on, or `image` when given, and returns its text lines in screen (image) pixels.
 * Needs Tesseract (package tesseract-ocr / tesseract), a screenshot tool unless `image` is given, and preferably
 * ImageMagick for the enlarging.
 * @param {{ image?: string, scale?: number, timeout?: number, env?: NodeJS.ProcessEnv }} [opts]
 * @returns {Promise<OcrLine[]>}
 */
export async function ocrScreen({ image, scale = 2.5, timeout = 60000, env = process.env } = {}) {
  const deadline = Date.now() + timeout;
  const left = () => Math.max(1000, deadline - Date.now());
  const tesseract = findTool('tesseract', env);
  if (!tesseract) {
    throw new Error('Tesseract OCR is not installed. Install the tesseract-ocr package (Debian/Ubuntu: tesseract-ocr; '
      + 'Fedora/Arch: tesseract with its English data, e.g. tesseract-langpack-eng or tesseract-data-eng).');
  }
  if (image && !fs.existsSync(image)) throw new Error(`Image not found: ${image}`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-hauling-ocr-'));
  try {
    let src = image;
    if (!src) { src = path.join(tmp, 'screen.png'); await screenshot(src, env, left); }
    let input = src, factor = 1;
    const magick = findTool('magick', env) || findTool('convert', env);
    if (magick && scale > 0 && scale !== 1) {
      input = path.join(tmp, 'big.png');
      await run(magick, [src, '-colorspace', 'Gray', '-filter', 'Catrom', '-resize', `${scale * 100}%`, '-negate', input],
        { env, timeout: Math.min(30000, left()) });
      factor = scale;
    }
    const tsv = await run(tesseract, [input, 'stdout', '--psm', '11', 'tsv'], { env, timeout: left(), maxBuffer: 1 << 26 });
    return parseTesseractTsv(tsv, factor);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
