// SC Hauling Planner: plans Star Citizen hauling contracts from Game.log.
//   node src/app.mjs [--mode window|mfd] [--home <dir>] [--no-window] [--port <n>]
// --mode window (default): everything in one desktop window; the program ends when the window is closed.
// --mode mfd: the same window for setup and fixes, plus the STOPS and CARGO pages on the two MFD screens (mfd-screens.py),
//   driven by the MFD buttons. It keeps running in the tray when the window is closed; Exit is in the tray menu.
// In both modes the buttons of any game controller (joystick, throttle, button box, gamepad) can be bound to the planner's
// actions in the window's Controls dialog (buttons.mjs, controls.json); --no-buttons leaves the controllers alone.
// --home: the data folder (default: data/ next to src/; the installed program passes --home ~/.local/share/sc-hauling-planner).
//   Game folders are in <home>/game-settings.json, the planner's files in <home>/hauling.
// For tests: --data <dir> (instead of <home>/hauling), --game-log <file> (instead of the game folder's) and --no-screens
// (MFD mode without the screens and the button reader).
// SC_HAULING_INPUT_SYS / SC_HAULING_INPUT_DEV point the controller reader at a fake sysfs and dev folder (tests).
// The window is a Chromium (or Chrome, Brave, Edge) --app window with its own profile (<data>/window), or the default
// browser (xdg-open) when none is found; served on 127.0.0.1 only and behind a per-start token. Never writes to the game folder.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createHauling, MFDS, MARKERS, DEVS, TARGETS } from './hauling.mjs';
import { setOnTop, onTopProblem } from './on-top.mjs';
import { buildHaulingPage, ACTIONS } from './page.mjs';
import { renderPng, findBrowser, SANDBOX_BLOCKED, markSandboxBlocked, sandboxArgs } from './render.mjs';
import { clampSpacing, DEFAULT_SPACING } from './bezel.mjs';
import { applyFix, shipSettings, saveShipSettings } from './fixes.mjs';
import { loadGameSettings, activeInstall, gamePaths, defaultSettings, detectInstalls, looksLikeGame, validGameSettings, samePath, slug, settingsFile, EXAMPLE_ROOT } from './game-paths.mjs';

const SRC = path.dirname(fileURLToPath(import.meta.url)), APP = path.resolve(SRC, '..');
const arg = (name, def) => { const i = process.argv.indexOf('--' + name); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : def; };
const HOME = path.resolve(arg('home', path.join(APP, 'data')));
const DATA = path.resolve(arg('data', path.join(HOME, 'hauling')));
const GAME_LOG = arg('game-log', '');
const OUT = path.join(DATA, 'desktop'); // the lock file and the log
const MODE = arg('mode', 'window') === 'mfd' ? 'mfd' : 'window', MFD = MODE === 'mfd';
const MFD_OUT = path.join(DATA, 'mfd'); // the MFD pages, their settings and the screens script's files
const NO_SCREENS = process.argv.includes('--no-screens'), NO_BUTTONS = process.argv.includes('--no-buttons');
let screensProc = null, screensStarts = 0; // MFD mode: the screens script (startScreens)
const F = { overrides: path.join(DATA, 'overrides.json'), ships: path.join(DATA, 'ship-settings.json'), lock: path.join(OUT, 'app.json'), log: path.join(OUT, 'app.log'),
  window: path.join(DATA, 'window.json') }; // window.json: { onTop } (the window's own settings)
const NO_WINDOW = process.argv.includes('--no-window');
const VERSION = (() => { try { return JSON.parse(fs.readFileSync(path.join(APP, 'version.json'), 'utf8')).version; } catch { return 'dev'; } })(); // version.json: in releases
const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
const writeJson = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file + '.tmp', JSON.stringify(value, null, 1)); fs.renameSync(file + '.tmp', file); };
fs.mkdirSync(OUT, { recursive: true });
const log = text => { const line = `${new Date().toLocaleTimeString()} ${text}`; console.log(line); try { fs.appendFileSync(F.log, line + '\n'); } catch { } };
try { if (fs.statSync(F.log).size > 1 << 20) fs.rmSync(F.log); } catch { }

// The window's browser: a Chromium-based one (not a headless shell). A snap browser cannot write hidden folders in home,
// so its window profile goes in its own snap folder.
const BROWSER = NO_WINDOW ? null : findBrowser();
const windowProfile = () => BROWSER?.snap
  ? path.join(os.homedir(), 'snap', BROWSER.snap, 'common', 'sc-hauling-planner-window-' + createHash('sha1').update(DATA).digest('hex').slice(0, 8))
  : path.join(DATA, 'window');
// Always on top (on-top.mjs) works on X11 windows: on a Wayland desktop the window then starts through XWayland.
const WAYLAND = !!process.env.WAYLAND_DISPLAY;
let windowOnX11 = !WAYLAND, onTopNote = '';
const onTopWanted = () => !!readJson(F.window, {}).onTop;
async function applyOnTop(on, tries) {
  const r = await setOnTop(on, { tries });
  onTopNote = r.ok ? '' : onTopProblem(r.error, { wayland: !windowOnX11 });
  if (onTopNote) log(onTopNote);
  rev++;
  return r.ok;
}
function openWindow(url) {
  if (NO_WINDOW) return null;
  const x11 = WAYLAND && !!process.env.DISPLAY && onTopWanted();
  if (x11) windowOnX11 = true;
  if (onTopWanted()) applyOnTop(true, 30).catch(e => log('On top: ' + e.message));
  if (!BROWSER) {
    const p = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
    p.on('error', e => log(`No browser found to open the window (${e.message}); open ${url}`));
    p.unref(); return null;
  }
  // The window's 'exit' and 'error' come from the browser that really runs it: when Chromium stops at once because its
  // sandbox is blocked (render.mjs), it is started again without the sandbox and the first one is not reported.
  const window = new EventEmitter();
  let child = null;
  const start = () => {
    const tried = sandboxArgs(BROWSER).length > 0;
    child = spawn(BROWSER.path, [`--app=${url}`, `--user-data-dir=${windowProfile()}`, '--no-first-run', '--no-default-browser-check', '--window-size=1500,920',
      ...(x11 ? ['--ozone-platform=x11'] : []), ...sandboxArgs(BROWSER)], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    child.stderr.on('data', d => {
      err = (err + d).slice(-4000);
      if (!tried && SANDBOX_BLOCKED.test(err)) child.kill('SIGKILL'); // fatal anyway; its crash report can take seconds
    });
    child.on('error', e => window.emit('error', e));
    child.on('exit', code => {
      if (!tried && SANDBOX_BLOCKED.test(err)) { markSandboxBlocked(); log('Chromium cannot use its sandbox here; opening the window without it.'); start(); return; }
      window.emit('exit', code);
    });
  };
  start();
  return Object.assign(window, { unref: () => { child?.unref(); /** @type {any} */ (child?.stderr)?.unref?.(); } });
}

// One planner at a time: a second start opens another window on the running one.
const running = readJson(F.lock, null);
if (running && !NO_WINDOW) {
  let alive = false;
  try { process.kill(running.pid, 0); alive = true; } catch { }
  if (alive) {
    const ok = await fetch(`http://127.0.0.1:${running.port}/ping`, { headers: { 'x-token': running.token } }).then(r => r.ok, () => false);
    if (ok) { openWindow(`http://127.0.0.1:${running.port}/?t=${running.token}`)?.unref(); process.exit(0); }
  }
}

// The game folder: the active one of <home>/game-settings.json, or the detected LIVE folder.
const gameSettings = () => { try { return loadGameSettings(HOME).settings; } catch (e) { log(e.message); return defaultSettings(); } };
const gameLog = () => GAME_LOG ? path.resolve(GAME_LOG) : gamePaths(activeInstall(gameSettings())).gameLog;
function gameState() {
  const settings = gameSettings(), active = activeInstall(settings);
  const folders = [...settings.installs, ...detectInstalls().filter(d => !settings.installs.some(i => samePath(i.root, d.root)))]
    .map(i => ({ name: i.name, root: i.root, active: !GAME_LOG && samePath(i.root, active.root), found: looksLikeGame(i.root) }));
  const log_ = gameLog();
  return { gameLog: log_, logFound: fs.existsSync(log_), name: GAME_LOG ? path.basename(path.dirname(log_)) : active.name, folders };
}
// Makes a folder the active game folder (adding it to the list when new); keeps the others for the editor.
function chooseGameFolder(root) {
  root = String(root || '').trim().replace(/^"|"$/g, '');
  if (!root || !path.isAbsolute(root)) throw new Error(`Give the full path of the game folder, such as ${EXAMPLE_ROOT}.`);
  if (!looksLikeGame(root)) throw new Error(`No Star Citizen game files in ${root}. Choose the channel folder (LIVE, PTU…) that holds Game.log.`);
  let saved = null;
  try { saved = loadGameSettings(HOME); } catch { }
  const settings = saved?.saved ? saved.settings : { version: 1, active: '', installs: [] };
  let hit = settings.installs.find(i => samePath(i.root, root));
  if (!hit) {
    let id = slug(path.basename(root)), n = 2;
    while (settings.installs.some(i => i.id === id)) id = `${slug(path.basename(root)).slice(0, 36)}-${n++}`;
    let name = path.basename(root) || root; const base = name;
    for (n = 2; settings.installs.some(i => i.name.toLowerCase() === name.toLowerCase()); n++) name = `${base} (${n})`;
    hit = { id, name, root: path.normalize(root), profile: 'default' };
    settings.installs = [...settings.installs, hit].slice(-20);
  }
  writeJson(settingsFile(HOME), validGameSettings({ ...settings, active: hit.id }));
}
// MFD mode: settings.json in MFD_OUT (buttons, bezel spacing, screens), with defaults for WinWing MFD1s on first start.
const M = { settings: path.join(MFD_OUT, 'settings.json'), assign: path.join(MFD_OUT, 'assign.json'), screens: path.join(MFD_OUT, 'screens.json'),
  open: path.join(MFD_OUT, 'open.flag'), exit: path.join(MFD_OUT, 'exit.flag') };
const stamp = p => { try { const s = fs.statSync(p); return `${s.mtimeMs}:${s.size}`; } catch { return '-'; } };
const mfdSettings = () => {
  const s = readJson(M.settings, {});
  return { haulingButtons: s.haulingButtons || {}, osbSpacing: clampSpacing(s.osbSpacing ?? DEFAULT_SPACING), screens: { L: 'auto', R: 'auto', ...(s.screens || {}) } };
};
if (MFD) {
  fs.mkdirSync(MFD_OUT, { recursive: true });
  for (const f of [M.open, M.exit, M.assign]) fs.rmSync(f, { force: true });
  const offered = Object.keys(MFDS.defaultButtons), s = readJson(M.settings, null);
  if (!s) writeJson(M.settings, { haulingButtons: Object.fromEntries(Object.keys(DEVS).map(d => [d, { ...MFDS.defaultButtons }])), osbSpacing: DEFAULT_SPACING, screens: { L: 'auto', R: 'auto' }, offered });
  else {
    // Actions added in a later version get their default button once, if that button is free (1.0.0 offered the first eight).
    const before = s.offered || ['toggle', 'prev', 'next', 'page', 'done', 'scan', 'layerUp', 'layerDown'], fresh = offered.filter(a => !before.includes(a));
    if (fresh.length) {
      const all = { ...(s.haulingButtons || {}) };
      for (const d of Object.keys(DEVS)) {
        const mine = { ...(all[d] || {}) };
        for (const a of fresh) if (!(a in mine) && !Object.values(mine).includes(MFDS.defaultButtons[a])) mine[a] = MFDS.defaultButtons[a];
        all[d] = mine;
      }
      writeJson(M.settings, { ...s, haulingButtons: all, offered: [...new Set([...before, ...offered])] });
    }
  }
}
// Controller buttons bound for the window reach it through /api/events (server-sent events), at once.
const listeners = new Set();
const toWindows = (/** @type {object} */ event) => { const text = `data: ${JSON.stringify(event)}\n\n`; for (const res of listeners) res.write(text); };
const inputRoots = Object.fromEntries([['sysRoot', process.env.SC_HAULING_INPUT_SYS], ['devRoot', process.env.SC_HAULING_INPUT_DEV]].filter(([, v]) => v));
const hauling = createHauling({ data: DATA, out: MFD ? MFD_OUT : OUT, render: MFD ? (html, png) => renderPng(html, png, 768, 768, { log }) : async () => {}, buttons: !NO_SCREENS && !NO_BUTTONS,
  devs: MFD ? DEVS : {}, log, inputRoots, onWindowAction: action => toWindows({ action }) });
let controlsKey = '';
const ctx = () => ({ gameLog: gameLog(), markers: Object.fromEntries(Object.keys(DEVS).map(d => [d, MARKERS])), spacing: MFD ? mfdSettings().osbSpacing : 0, size: 768 });
let rev = 0, lastKey = '';
async function refresh(force = false) {
  await hauling.update(ctx(), force);
  const p = hauling.plan;
  let key = `${p?.updated}|${hauling.message?.at}|${hauling.scanning}`;
  if (MFD) {
    checkAssign();
    const b = hauling.buttons;
    key += [M.settings, M.assign, M.screens, ...Object.values(DEVS).map(d => path.join(MFD_OUT, d.file + '.png'))].map(stamp).join('|') + `|${b.connected}|${b.error}`;
  }
  const c = JSON.stringify(hauling.controls.state);
  if (c !== controlsKey) { controlsKey = c; toWindows({ refresh: true }); } // a capture finished: the window updates now
  key += '|' + c;
  if (key !== lastKey) { lastKey = key; rev++; }
}
// Button assignment: the window asks (assign.json { dev, action }); the next press of that MFD adds { button } (hauling.mjs).
function checkAssign() {
  const a = readJson(M.assign, null);
  if (!a) return;
  if (a.button) {
    const s = readJson(M.settings, {}), all = s.haulingButtons || {}, mine = { ...(all[a.dev] || {}) };
    for (const k of Object.keys(mine)) if (mine[k] === a.button) delete mine[k]; // one action per button
    mine[a.action] = a.button;
    writeJson(M.settings, { ...s, haulingButtons: { ...all, [a.dev]: mine } });
    fs.rmSync(M.assign, { force: true });
    log(`MFD button: ${a.dev} ${a.action} = ${a.button}`);
  } else if (Date.now() - Date.parse(a.started || 0) > 30000) fs.rmSync(M.assign, { force: true });
}
function mfdState() {
  const s = mfdSettings(), a = readJson(M.assign, null), screens = readJson(M.screens, { screens: [], used: {} });
  return {
    devices: Object.entries(DEVS).map(([dev, d]) => ({ dev, title: d.title, role: dev === 'mfd-l' ? 'L' : 'R', image: stamp(path.join(MFD_OUT, d.file + '.png')) })),
    actions: ACTIONS, spots: MFDS.spots, buttons: s.haulingButtons, spacing: s.osbSpacing, choice: s.screens, screens: screens.screens || [], used: screens.used || {},
    assigning: a && !a.button ? { dev: a.dev, action: a.action } : null, connected: hauling.buttons.connected, buttonError: hauling.buttons.error,
    views: hauling.views, screensRunning: !!screensProc,
  };
}

function state() {
  const plan = hauling.plan, wiki = hauling.wiki, o = readJson(F.overrides, {});
  const ships = (wiki?.ships || []).map(s => ({ slug: s.slug, name: s.name, capacity: s.capacity, grids: s.grids }));
  return {
    rev, version: VERSION, mode: MODE, mfd: MFD ? mfdState() : null,
    window: { onTop: onTopWanted(), note: onTopNote },
    controls: { ...hauling.controls.state, targets: MFD ? TARGETS : ['all'], titles: Object.fromEntries(Object.entries(DEVS).map(([d, v]) => [d, v.title])), off: NO_SCREENS || NO_BUTTONS }, plan, ship: o.ship || null, game: gameState(), message: hauling.message, scanning: hauling.scanning, scanAt,
    shipSettings: o.ship ? shipSettings(readJson(F.ships, {}), o, o.ship) : null, ships,
    hidden: (o.hidden || []).length,
  };
}
function names() {
  const wiki = hauling.wiki;
  return { places: [...new Set((wiki?.places || []).filter(p => p.type !== 'Star').map(p => p.name))].sort(), cargo: wiki?.commodities || [] };
}

let scanAt = null, scanTimer = null;
function startScan(delay) {
  clearTimeout(scanTimer);
  scanAt = Date.now() + delay * 1000; rev++;
  scanTimer = setTimeout(async () => {
    scanAt = null;
    try { await hauling.scan(null); } catch (e) { log('Scan: ' + e.message); }
    await refresh(true).catch(e => log(e.message));
  }, delay * 1000);
}

async function act(a) {
  if (a.type === 'scan') { startScan(Math.max(0, Math.min(30, +a.delay || 0))); return; }
  if (a.type === 'scanCancel') { clearTimeout(scanTimer); scanAt = null; rev++; return; }
  if (a.type === 'onTop') {
    const on = !!a.on;
    writeJson(F.window, { ...readJson(F.window, {}), onTop: on });
    rev++;
    await applyOnTop(on, 4); // a problem shows in the window as state.window.note; the setting is kept either way
    if (!on) onTopNote = '';
    return;
  }
  if (a.type?.startsWith('ctl')) {
    const target = MFD ? String(a.target || 'all') : 'all';
    if (a.type === 'ctlCapture') hauling.controls.capture(String(a.action), target);
    else if (a.type === 'ctlCancel') hauling.controls.cancel();
    else if (a.type === 'ctlClear') hauling.controls.clear(String(a.device), String(a.button));
    else if (a.type === 'ctlTarget') hauling.controls.retarget(String(a.device), String(a.button), target);
    else throw new Error('Unknown controls action.');
    await refresh(); return;
  }
  if (a.type === 'gameFolder') { if (GAME_LOG) throw new Error('Started with --game-log; the game folder is fixed.'); chooseGameFolder(a.root); rev++; await refresh(true); return; }
  if (a.type?.startsWith('mfd')) {
    if (!MFD) throw new Error('The MFDs are used only in MFD mode.');
    const s = readJson(M.settings, {});
    if (a.type === 'mfdScreen') {
      if (!['L', 'R'].includes(a.role) || !/^(auto|none|-?\d+,-?\d+,\d+,\d+)$/.test(String(a.screen))) throw new Error('Unknown screen.');
      writeJson(M.settings, { ...s, screens: { ...mfdSettings().screens, [a.role]: a.screen } });
    } else if (a.type === 'mfdSpacing') writeJson(M.settings, { ...s, osbSpacing: clampSpacing(+a.spacing) });
    else if (!DEVS[a.dev] || !ACTIONS[a.action]) throw new Error('Unknown MFD button.');
    else if (a.type === 'mfdAssign') writeJson(M.assign, { dev: a.dev, action: a.action, started: new Date().toISOString() });
    else if (a.type === 'mfdAssignCancel') fs.rmSync(M.assign, { force: true });
    else if (a.type === 'mfdClear') { const all = s.haulingButtons || {}, mine = { ...(all[a.dev] || {}) }; delete mine[a.action]; writeJson(M.settings, { ...s, haulingButtons: { ...all, [a.dev]: mine } }); }
    else throw new Error('Unknown MFD action.');
    await refresh(); return;
  }
  if (a.type === 'shipSettings') {
    const o = readJson(F.overrides, {});
    if (!o.ship) throw new Error('Choose your ship first.');
    const r = saveShipSettings(readJson(F.ships, {}), o, o.ship, a.access, a.offGrid);
    writeJson(F.ships, r.ships); writeJson(F.overrides, r.overrides);
  } else writeJson(F.overrides, applyFix(readJson(F.overrides, {}), a, hauling.plan));
  await refresh(true);
}

const TOKEN = randomBytes(16).toString('hex');
let port = +arg('port', 0), lastSeen = Date.now(), byeAt = 0;
const send = (res, code, body, type = 'application/json; charset=utf-8') => {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    // Only this window: the local address, and the launch token on every request but the page itself.
    if (req.headers.host !== `127.0.0.1:${port}`) return send(res, 403, { error: 'Forbidden' });
    if (url.pathname === '/' && req.method === 'GET') {
      if (url.searchParams.get('t') !== TOKEN) return send(res, 403, 'Open SC Hauling Planner from its shortcut.', 'text/plain; charset=utf-8');
      return send(res, 200, fs.readFileSync(path.join(SRC, 'app.html'), 'utf8'), 'text/html; charset=utf-8');
    }
    // An MFD page image, for the previews in the window (an <img> sends no headers, so the token is in the query).
    if (url.pathname === '/mfd.png' && req.method === 'GET' && url.searchParams.get('t') === TOKEN && MFD) {
      const d = DEVS[url.searchParams.get('dev')], file = d && path.join(MFD_OUT, d.file + '.png');
      if (!file || !fs.existsSync(file)) return send(res, 404, { error: 'Not found' });
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' });
      return res.end(fs.readFileSync(file));
    }
    // The window closing (or reloading): sent as a beacon, which carries no headers, so the token is in the query.
    if (url.pathname === '/bye' && req.method === 'POST' && url.searchParams.get('t') === TOKEN) { byeAt = Date.now(); return send(res, 204, ''); }
    if (url.pathname === '/api/events' && req.method === 'GET') { // EventSource sends no headers: the token is in the query
      if (url.searchParams.get('t') !== TOKEN) return send(res, 403, { error: 'Forbidden' });
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      res.write(': hello\n\n');
      listeners.add(res);
      req.on('close', () => listeners.delete(res));
      return;
    }
    if (req.headers['x-token'] !== TOKEN) return send(res, 403, { error: 'Forbidden' });
    lastSeen = Date.now();
    if (url.pathname === '/ping') return send(res, 200, { ok: true });
    if (url.pathname === '/api/state' && req.method === 'GET') {
      if (url.searchParams.has('rev') && +url.searchParams.get('rev') === rev) return send(res, 200, { rev, same: true });
      return send(res, 200, state());
    }
    if (url.pathname === '/api/names' && req.method === 'GET') return send(res, 200, names());
    if (url.pathname === '/api/page' && req.method === 'GET') {
      if (!hauling.plan) return send(res, 200, '<!doctype html><body style="background:#000"></body>', 'text/html; charset=utf-8');
      const q = k => Math.max(0, Math.floor(+url.searchParams.get(k) || 0));
      const size = Math.max(320, Math.min(2400, q('w'))), height = Math.max(240, Math.min(2400, q('h')));
      const html = buildHaulingPage({ plan: { ...hauling.plan, errors: hauling.wiki?.errors || [] }, view: { page: url.searchParams.get('page') === 'cargo' ? 'cargo' : 'stops', stop: q('stop'), layer: q('layer') },
        size, height, frame: false, title: url.searchParams.get('page') === 'cargo' ? 'CARGO' : 'ROUTE', note: hauling.message && Date.now() - Date.parse(hauling.message.at) < 20000 ? hauling.message.text : '' });
      return send(res, 200, html, 'text/html; charset=utf-8');
    }
    if (url.pathname === '/api/act' && req.method === 'POST') {
      if (!/^application\/json/.test(req.headers['content-type'] || '')) return send(res, 415, { error: 'JSON only' });
      let body = '';
      for await (const chunk of req) { body += chunk; if (body.length > 1e5) return send(res, 413, { error: 'Too large' }); }
      try { await act(JSON.parse(body)); } catch (e) { return send(res, 400, { error: e.message }); }
      return send(res, 200, state());
    }
    send(res, 404, { error: 'Not found' });
  } catch (e) { log(e.stack || e.message); send(res, 500, { error: e.message }); }
});
await new Promise(res => server.listen(port, '127.0.0.1', () => res(undefined)));
port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
writeJson(F.lock, { pid: process.pid, port, token: TOKEN, started: new Date().toISOString() });
const quit = () => {
  try { if (readJson(F.lock, {}).pid === process.pid) fs.rmSync(F.lock, { force: true }); } catch { }
  hauling.stop(); try { screensProc?.kill(); } catch { }
  process.exit(0);
};
process.on('SIGINT', quit); process.on('SIGTERM', quit);

const url = `http://127.0.0.1:${port}/?t=${TOKEN}`;
log(`Hauling planner (${MODE} mode): ${url}${NO_WINDOW ? '' : ' (opening the window)'}; Game.log ${gameLog()}`);
const browser = openWindow(url), opened = Date.now();
// 'closed' when the window is closed; 'handed' when the browser passed the window to one already running on this profile
// (Chromium does that through its profile's singleton lock) and returned at once, or failed to start.
// Then (and with no browser at all) the window's polls are the only sign of life.
let browserExit = null;
browser?.on('exit', () => { browserExit = Date.now() - opened < 5000 ? 'handed' : 'closed'; });
browser?.on('error', e => { browserExit = 'handed'; log('Browser: ' + e.message); });

// MFD mode: the pages on the MFD screens and the tray icon (restarted if it stops on its own).

function startScreens() {
  if (!MFD || NO_SCREENS) return;
  const icon = ['icon.png', 'icon.svg'].map(f => path.join(APP, f)).find(f => fs.existsSync(f)); // the tray icon, when the program has one
  const args = [path.join(SRC, 'mfd-screens.py'), '--out', MFD_OUT, '--app-pid', String(process.pid), ...(icon ? ['--icon', icon] : [])];
  let err = '';
  screensProc = spawn('python3', args, { stdio: ['ignore', 'ignore', 'pipe'] });
  screensProc.on('error', e => { err = e.message; }); // no python3: 'exit' follows and reports it
  screensProc.stderr.on('data', d => { err = (err + d).slice(-2000); });
  screensProc.on('close', code => { // 'close', not 'exit': it also follows a failed start
    screensProc = null; rev++;
    if (fs.existsSync(M.exit)) return;
    log(`MFD screens stopped (${code}): ${err.trim().split(/\r?\n/)[0] || 'no message'}`);
    if (code === 2 || code === 3) return; // no display or no GTK for Python: a restart cannot help
    if (++screensStarts < 5) setTimeout(startScreens, 3000 * screensStarts);
  });
}
startScreens();

// Keep the plan current. Window mode: end when the window has gone (browser closed and no requests for a while).
// MFD mode: run until Exit in the tray menu; the tray's Open planner window opens a window.
await refresh(true).catch(e => log(e.message));
for (;;) {
  await new Promise(r => setTimeout(r, 1500));
  await refresh().catch(e => log(e.message));
  if (MFD) {
    if (fs.existsSync(M.exit)) { fs.rmSync(M.exit, { force: true }); log('Exit from the tray.'); quit(); }
    if (fs.existsSync(M.open)) { fs.rmSync(M.open, { force: true }); openWindow(url)?.unref(); }
    continue;
  }
  if (NO_WINDOW) continue;
  if (browserExit === 'closed') { log('Window closed.'); quit(); }
  // The page said goodbye and no page has asked for anything since (a reload asks again at once).
  if (byeAt && lastSeen < byeAt && Date.now() - byeAt > 4000) { log('Window closed.'); quit(); }
  // A minimised window may poll only about once a minute.
  if ((!browser || browserExit === 'handed') && Date.now() - lastSeen > 180000) { log('No window for 3 minutes.'); quit(); }
}
