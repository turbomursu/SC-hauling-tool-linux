// Builds the SC Hauling Planner release (Linux): npm run build (node release/build.mjs [--no-start-test])
// Output in dist/:
//   sc-hauling-planner-linux-<version>.tar.gz   one top folder sc-hauling-planner-linux-<version>/ with
//       app/                       the program: src/, package.json, version.json, icon.svg and icon.png
//       install.sh, uninstall.sh   per-user install into ~/.local (release/linux/), no root needed
//       70-sc-hauling-mfd.rules    udev rule for reading the MFD buttons (install.sh prints the sudo command for it)
//       README.md, LICENSE, THIRD-PARTY-NOTICES.txt
//   INSTALL.md, SHA256SUMS.txt
// Node.js is not bundled: the installed planner runs on the computer's Node.js 20 or newer.
// The icon is the window's SVG icon; icon.png is drawn from it with a Chromium-based browser if one is found (render.mjs).
// Before packing, the staged planner is started once in each mode on the test Game.log (--no-start-test skips this).
// The version is package.json's. Nothing is downloaded.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findBrowser } from '../src/render.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(HERE, '..');
const { version: VERSION } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const NAME = 'SC Hauling Planner';
const TOP = `sc-hauling-planner-linux-${VERSION}`;
const DIST = path.join(ROOT, 'dist');
const WORK = path.join(DIST, 'build');
const STAGE = path.join(WORK, TOP);
const UDEV = path.join(HERE, 'linux', '70-sc-hauling-mfd.rules');
const step = text => console.log('·', text);

// The program: everything in src/ except Windows leftovers and caches (checked by the start-up tests below).
const FILES = fs.readdirSync(path.join(ROOT, 'src'), { withFileTypes: true })
  .filter(d => d.isFile() && !/\.(ps1|cs|pyc)$/i.test(d.name)).map(d => `src/${d.name}`);

if (process.platform !== 'linux') throw new Error('The release is built on Linux.');
if (!fs.existsSync(UDEV)) throw new Error('The udev rule is missing: ' + UDEV);

fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(STAGE, { recursive: true });

step(`Program files (version ${VERSION})`);
for (const f of FILES) {
  const from = path.join(ROOT, f), to = path.join(STAGE, 'app', f);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  fs.chmodSync(to, /\.(py|sh)$/.test(f) ? 0o755 : 0o644);
}
fs.writeFileSync(path.join(STAGE, 'app', 'package.json'), JSON.stringify({ name: 'sc-hauling-tool-linux', version: VERSION, private: true, type: 'module', license: 'GPL-2.0-only' }, null, 2) + '\n');
fs.writeFileSync(path.join(STAGE, 'app', 'version.json'), JSON.stringify({ version: VERSION }));

for (const f of ['install.sh', 'uninstall.sh']) {
  fs.copyFileSync(path.join(HERE, 'linux', f), path.join(STAGE, f));
  fs.chmodSync(path.join(STAGE, f), 0o755);
}
fs.copyFileSync(UDEV, path.join(STAGE, path.basename(UDEV)));
fs.chmodSync(path.join(STAGE, path.basename(UDEV)), 0o644);

const install = fs.readFileSync(path.join(HERE, 'INSTALL.md'), 'utf8').replaceAll('{{version}}', VERSION);
fs.writeFileSync(path.join(STAGE, 'README.md'), install);
fs.copyFileSync(path.join(ROOT, 'LICENSE'), path.join(STAGE, 'LICENSE')); // GPL-2.0-only
fs.writeFileSync(path.join(STAGE, 'THIRD-PARTY-NOTICES.txt'), [
  `${NAME} ${VERSION}`, '',
  'The planner runs on the Node.js installed on your computer (https://nodejs.org); none is bundled.', '',
  'The planner reads Star Citizen place, ship and commodity data from the Star Citizen Wiki API',
  '(https://api.star-citizen.wiki) and keeps a copy in your data folder.', '',
  'Star Citizen is a trademark of Cloud Imperium Rights LLC. This tool is not made or endorsed by Cloud Imperium.', '',
].join('\n'));

// ---- icon: the window's SVG icon, and a 256 px PNG of it (tray, desktop entries) when a browser can draw it ----
step('Icon');
const svg = decodeURIComponent(/<link rel="icon" href="data:image\/svg\+xml,([^"]+)"/.exec(fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8'))[1]);
fs.writeFileSync(path.join(STAGE, 'app', 'icon.svg'), svg);
async function drawPng(size, png) {
  const browser = findBrowser({ headless: true });
  if (!browser) return false;
  const html = path.join(WORK, `icon-${size}.html`);
  fs.writeFileSync(html, `<!doctype html><html><body style="margin:0;background:transparent"><img src="data:image/svg+xml,${encodeURIComponent(svg)}" width="${size}" height="${size}" style="display:block"></body></html>`);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'hauling-icon-'));
  try {
    await new Promise(res => spawn(browser.path, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1', '--no-first-run',
      '--default-background-color=00000000', ...(browser.playwright ? ['--no-sandbox'] : []), `--user-data-dir=${profile}`, `--window-size=${size},${size}`,
      `--screenshot=${png}`, pathToFileURL(html).href], { stdio: 'ignore' }).on('exit', res).on('error', res));
    for (let i = 0; i < 100 && !fs.existsSync(png); i++) await new Promise(r => setTimeout(r, 100));
  } finally { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); }
  return fs.existsSync(png);
}
if (!await drawPng(256, path.join(STAGE, 'app', 'icon.png'))) console.log('  icon.png could not be drawn (no Chromium-based browser that runs here); icon.svg is used');

// ---- start-up tests: the staged planner starts on the test Game.log in both modes; MFD mode draws both pages ----
async function startUp(mode) {
  step(`Start-up test of the packaged planner (${mode} mode)`);
  const data = path.join(WORK, 'smoke-' + mode), cache = d => JSON.stringify({ fetched: new Date().toISOString(), data: d });
  // A small copy of the wiki lists, so the check needs no internet.
  fs.mkdirSync(path.join(data, 'hauling'), { recursive: true });
  for (const [f, d] of Object.entries({
    places: [{ id: 'pt', name: 'Port Tressler', type: 'Station', system: 'stanton', x: 1e9, y: 0, z: 0 }, { id: 'eh', name: 'Everus Harbor', type: 'Station', system: 'stanton', x: 2e9, y: 0, z: 0 }],
    'cargo-ships': [{ name: 'Raft', slug: 'argo-raft', capacity: 192, grids: [{ w: 8, h: 2, l: 12, scu: 192, maxBox: 16, external: true }] }],
    commodities: ['Scrap', 'Stims'], boxes: { 1: [1, 1, 1], 2: [1, 1, 2], 4: [2, 1, 2], 8: [2, 2, 2], 16: [2, 2, 4], 24: [2, 2, 6], 32: [2, 2, 8] },
  })) fs.writeFileSync(path.join(data, 'hauling', f + '.json'), cache(d));
  const proc = spawn(process.execPath, [path.join(STAGE, 'app', 'src', 'app.mjs'), '--mode', mode, '--no-window', '--no-screens', '--home', data,
    '--game-log', path.join(ROOT, 'tests', 'fixtures', 'game-log-hauling.log')], { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, SC_HAULING_LIBRARY: path.join(data, 'no-games') } });
  let err = '';
  proc.stderr.on('data', d => { err += d; });
  try {
    const lock = path.join(data, 'hauling', 'desktop', 'app.json');
    for (let i = 0; i < 150 && !fs.existsSync(lock) && proc.exitCode == null; i++) await new Promise(r => setTimeout(r, 100));
    if (!fs.existsSync(lock)) throw new Error('The packaged planner did not start:\n' + err);
    const { port, token } = JSON.parse(fs.readFileSync(lock, 'utf8'));
    const page = await fetch(`http://127.0.0.1:${port}/?t=${token}`);
    const state = await (await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { 'x-token': token } })).json();
    const html = page.ok ? await page.text() : '';
    if (!html.includes('HAULING PLANNER') || state.version !== VERSION || state.mode !== mode) throw new Error(`The packaged planner did not serve its window (page ${page.status}, version ${state.version}, mode ${state.mode}, error ${state.error || '-'}).`);
    if (mode === 'mfd') {
      const pngs = ['hauling-l', 'hauling-r'].map(f => path.join(data, 'hauling', 'mfd', f + '.png'));
      for (let i = 0; i < 400 && !pngs.every(f => fs.existsSync(f)); i++) await new Promise(r => setTimeout(r, 100));
      const appLog = (() => { try { return fs.readFileSync(path.join(data, 'hauling', 'desktop', 'app.log'), 'utf8').slice(-1500); } catch { return ''; } })();
      if (!pngs.every(f => fs.existsSync(f))) throw new Error('The packaged planner did not draw the MFD pages (it needs a Chromium-based browser that runs):\n' + err + appLog);
    }
  } finally { proc.kill(); }
  await new Promise(r => setTimeout(r, 500));
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
if (!process.argv.includes('--no-start-test')) {
  await startUp('window');
  await startUp('mfd');
}

// ---- tarball (one top folder, files owned by root:root inside the archive) ----
step('Tarball');
const tarball = path.join(DIST, `${TOP}.tar.gz`);
for (const f of fs.readdirSync(WORK)) if (f !== TOP) fs.rmSync(path.join(WORK, f), { recursive: true, force: true });
execFileSync('tar', ['--sort=name', '--owner=0', '--group=0', '--numeric-owner', '-czf', tarball, '-C', WORK, TOP], { stdio: ['ignore', 'inherit', 'inherit'] });

fs.writeFileSync(path.join(DIST, 'INSTALL.md'), install);
fs.writeFileSync(path.join(DIST, 'SHA256SUMS.txt'), `${crypto.createHash('sha256').update(fs.readFileSync(tarball)).digest('hex')}  ${path.basename(tarball)}\n`);
fs.rmSync(WORK, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
for (const f of fs.readdirSync(DIST)) console.log(`  ${f}  ${(fs.statSync(path.join(DIST, f)).size / 1e6).toFixed(2)} MB`);
