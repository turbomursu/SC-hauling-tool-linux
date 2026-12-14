// Draws an MFD page (HTML) into a PNG with a headless Chromium-based browser, for the MFD screens.
// findBrowser() is shared with app.mjs, which opens the planner window with the same browser.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// Chromium-based browsers, in order of preference, looked up on PATH.
const NAMES = ['chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable', 'brave-browser', 'microsoft-edge', 'microsoft-edge-stable'];
const WINDOWS = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'];

const isFile = p => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const onPath = name => (process.env.PATH || '').split(path.delimiter).filter(Boolean).map(dir => path.join(dir, name)).find(p => {
  try { fs.accessSync(p, fs.constants.X_OK); return isFile(p); } catch { return false; }
});
// A snap browser (Ubuntu's chromium) has its own /tmp and cannot read hidden folders in home, so it is the last choice.
// Its snap name, for /snap/bin/<name> and for wrapper scripts that run it (Ubuntu's /usr/bin/chromium-browser); else ''.
function snapName(p) {
  const direct = p.match(/^\/snap\/bin\/([\w-]+)/);
  if (direct) return direct[1];
  try {
    if (fs.statSync(p).size > 65536) return '';
    const text = fs.readFileSync(p, 'latin1');
    return (text.startsWith('#!') && text.match(/\/snap\/bin\/([\w-]+)/)?.[1]) || '';
  } catch { return ''; }
}

/** Playwright's own Chromium builds (npx playwright install chromium), newest first; headless shells only when `headless`. */
function playwrightBrowsers(headless) {
  const root = process.env.PLAYWRIGHT_BROWSERS_PATH && process.env.PLAYWRIGHT_BROWSERS_PATH !== '0' ? process.env.PLAYWRIGHT_BROWSERS_PATH : path.join(os.homedir(), '.cache', 'ms-playwright');
  let dirs = [];
  try { dirs = fs.readdirSync(root); } catch { return []; }
  const version = d => +(d.match(/-(\d+)$/)?.[1] || 0);
  const full = dirs.filter(d => /^chromium-\d+$/.test(d)).sort((a, b) => version(b) - version(a)).map(d => path.join(root, d, 'chrome-linux64', 'chrome'));
  const shell = dirs.filter(d => /^chromium_headless_shell-\d+$/.test(d)).sort((a, b) => version(b) - version(a))
    .map(d => path.join(root, d, 'chrome-headless-shell-linux64', 'chrome-headless-shell'));
  return (headless ? [...shell, ...full] : full).filter(isFile);
}

/**
 * The browser to use: SC_HAULING_BROWSER, then a Chromium-based browser on PATH, then Playwright's Chromium.
 * `headless`: for drawing pages (a headless shell will do); otherwise for a window.
 * @returns {{ path: string, snap: string, playwright: boolean } | null}  snap: the snap's name, or ''
 */
export function findBrowser({ headless = false } = {}) {
  const pick = (p, playwright = false) => ({ path: p, snap: snapName(p), playwright });
  const wanted = process.env.SC_HAULING_BROWSER;
  if (wanted) {
    const p = path.isAbsolute(wanted) ? wanted : onPath(wanted);
    if (p && isFile(p)) return pick(p);
  }
  if (process.platform === 'win32') { const p = WINDOWS.find(isFile); return p ? pick(p) : null; }
  const found = NAMES.map(onPath).filter(Boolean);
  const own = found.find(p => !snapName(p));
  if (own) return pick(own);
  const pw = playwrightBrowsers(headless)[0];
  if (pw) return pick(pw, true);
  return found[0] ? pick(found[0]) : null;
}

// Waits until the file exists and its size has stopped changing.
async function settled(file, ms = 30000) {
  for (let t = 0, prev = -1; t < ms; t += 100) {
    let size = -1;
    try { size = fs.statSync(file).size; } catch { }
    if (size > 0 && size === prev) return;
    prev = size;
    await new Promise(res => setTimeout(res, 100));
  }
}

let browser;
// Chromium refuses to start when it cannot set up its sandbox: Ubuntu 23.10+ blocks unprivileged user namespaces for
// browsers that ship no AppArmor profile (a downloaded Chromium, Playwright's). The planner then runs it without the
// sandbox, once seen: it only ever loads the planner's own local pages.
export const SANDBOX_BLOCKED = /No usable sandbox/i;
let sandboxBlocked = false;
export const markSandboxBlocked = () => { sandboxBlocked = true; };
/** Chromium flags for the sandbox: --no-sandbox for Playwright's builds and once the sandbox was seen blocked. */
export const sandboxArgs = b => (b?.playwright || sandboxBlocked ? ['--no-sandbox'] : []);

// log: where the planner's log goes (the sandbox fallback, and what Chromium is doing when a drawing is slow).
export async function renderPng(html, png, w = 768, h = 768, { log = (/** @type {string} */ _text) => {} } = {}) {
  browser ??= findBrowser({ headless: true });
  if (!browser) {
    throw new Error('No Chromium-based browser was found to draw the MFD pages. Install Chromium or Google Chrome, '
      + 'or set SC_HAULING_BROWSER to the path of one.');
  }
  const htmlFile = png.replace(/\.png$/, '.html'), tmp = png + '.tmp.png';
  fs.writeFileSync(htmlFile, html);
  const profiles = [];
  // One Chromium run, in a fresh profile. Done when the screenshot has stopped growing or Chromium has exited, whichever
  // comes first: a helper process (crashpad) can outlive Chromium and keep its output open, so neither the pipes
  // closing nor Chromium exiting on its own is waited for.
  const draw = () => new Promise((res, rej) => {
    fs.rmSync(tmp, { force: true });
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'hauling-render-'));
    profiles.push(profile);
    const child = spawn(browser.path, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1', '--no-first-run',
      '--no-default-browser-check', '--mute-audio', ...sandboxArgs(browser), `--user-data-dir=${profile}`, `--window-size=${w},${h}`, `--screenshot=${tmp}`,
      pathToFileURL(htmlFile).href], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '', done = false, prev = -1, exited = null;
    const started = Date.now(), name = path.basename(png);
    const lastLine = () => err.trim().split('\n').filter(l => !/^#\d|^\s*$/.test(l)).pop() || 'none';
    const report = () => {
      let size = 'no screenshot yet';
      try { size = fs.statSync(tmp).size + ' bytes'; } catch { /* not yet */ }
      log(`Drawing ${name}: ${Math.round((Date.now() - started) / 1000)} s, Chromium ${exited == null ? `(pid ${child.pid}) still running` : `exited (${exited})`}, `
        + `${size}${sandboxArgs(browser).length ? ', no sandbox' : ''}; last Chromium message: ${lastLine().slice(0, 300)}`);
    };
    const slow = [setTimeout(report, 5000), setTimeout(report, 20000)];
    const finish = (/** @type {Error | null} */ e) => {
      if (done) return;
      done = true; clearInterval(watch); clearTimeout(limit); slow.forEach(clearTimeout);
      if (child.exitCode == null && child.signalCode == null) child.kill('SIGKILL');
      child.stderr.destroy();
      if (e) rej(e); else res(undefined);
    };
    // A blocked sandbox is fatal, but Chromium can take many seconds to print its crash report before it exits: stop it
    // at the first sign, so the retry starts at once.
    child.stderr.on('data', d => {
      err = (err + d).slice(-4000);
      if (!sandboxArgs(browser).length && SANDBOX_BLOCKED.test(err)) finish(Object.assign(new Error('No usable sandbox'), { stderr: err }));
    });
    const watch = setInterval(() => {
      let size = -1;
      try { size = fs.statSync(tmp).size; } catch { /* not yet */ }
      if (size > 0 && size === prev) finish(null);
      prev = size;
    }, 150);
    const limit = setTimeout(() => finish(Object.assign(new Error('Chromium did not draw the page in 60 s.'), { stderr: err })), 60000);
    child.on('error', e => finish(e));
    child.on('exit', code => { exited = code; }); // for report()
    child.on('exit', code => setTimeout(() => {
      try { if (fs.statSync(tmp).size > 0) return finish(null); } catch { /* no screenshot */ }
      finish(Object.assign(new Error(`Chromium stopped (${code}) without drawing the page: ${err.trim().split('\n').find(l => /FATAL|ERROR/.test(l)) || err.trim().split('\n')[0] || 'no message'}`), { stderr: err }));
    }, 300));
  });
  const t0 = Date.now();
  try {
    try { await draw(); }
    catch (e) {
      if (sandboxArgs(browser).length || !SANDBOX_BLOCKED.test(e.stderr || e.message)) throw e;
      markSandboxBlocked();
      log(`Chromium cannot use its sandbox here (No usable sandbox, seen after ${((Date.now() - t0) / 1000).toFixed(1)} s); drawing the MFD pages without it.`);
      await draw();
    }
    await settled(tmp);
  } finally {
    for (const p of profiles) { try { fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* the browser may still hold it */ } }
  }
  const b = fs.readFileSync(tmp);
  if (b.readUInt32BE(16) !== w || b.readUInt32BE(20) !== h) throw new Error(`Rendered ${b.readUInt32BE(16)}x${b.readUInt32BE(20)}, expected ${w}x${h}`);
  fs.renameSync(tmp, png); // atomic replace, so the screens never read a half-written image
}
