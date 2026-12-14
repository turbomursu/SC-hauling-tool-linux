// Always on top: the helper with stand-in wmctrl / xdotool scripts, and the window's On top switch.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setOnTop, setOnTopOnce, onTopProblem } from '../src/on-top.mjs';

/** A folder with executable stand-ins; each logs its arguments to calls.log. */
function tools(scripts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ontop-test-'));
  for (const [name, body] of Object.entries(scripts)) {
    fs.writeFileSync(path.join(dir, name), `#!/bin/sh\necho "${name} $*" >> "${dir}/calls.log"\n${body}\n`, { mode: 0o755 });
  }
  const calls = () => { try { return fs.readFileSync(path.join(dir, 'calls.log'), 'utf8').trim().split('\n'); } catch { return []; } };
  return { dir, calls, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('on top with wmctrl: waits for the window by its exact title, then adds or removes "above"', async () => {
  // The window appears on the third try.
  const t = tools({ wmctrl: '[ "$(wc -l < "$(dirname "$0")/calls.log")" -ge 3 ]' });
  try {
    const env = { PATH: `${t.dir}:/usr/bin:/bin`, DISPLAY: ':0' }; // the stand-in uses wc and dirname
    expect(await setOnTop(true, { env, every: 10 })).toEqual({ ok: true, error: '' });
    expect(t.calls()).toEqual(Array(3).fill('wmctrl -F -r Hauling Planner -b add,above'));
    expect(await setOnTopOnce(false, { env })).toEqual({ ok: true, error: '' });
    expect(t.calls().at(-1)).toBe('wmctrl -F -r Hauling Planner -b remove,above');
    expect(await setOnTop(true, { env: { PATH: t.dir }, every: 10 })).toEqual({ ok: false, error: 'no-x11' });
  } finally { t.done(); }
});

test('on top with xdotool, and the messages when it cannot be done', async () => {
  const t = tools({ xdotool: 'case "$1" in search) echo 41943041; echo 41943099;; esac' });
  const none = tools({});
  try {
    expect(await setOnTopOnce(true, { env: { PATH: t.dir, DISPLAY: ':0' } })).toEqual({ ok: true, error: '' });
    expect(t.calls()).toEqual(['xdotool search --name ^Hauling Planner$', 'xdotool windowstate --add ABOVE 41943041', 'xdotool windowstate --add ABOVE 41943099']);
    expect(await setOnTopOnce(true, { env: { PATH: none.dir, DISPLAY: ':0' } })).toEqual({ ok: false, error: 'no-tool' });
    expect(onTopProblem('no-tool')).toContain('install the wmctrl package');
    expect(onTopProblem('not-found', { wayland: true })).toContain('after a restart');
    expect(onTopProblem('no-x11')).toContain('XWayland');
  } finally { t.done(); none.done(); }
});

const now = new Date().toISOString();
const cache = data => JSON.stringify({ fetched: now, data });
function seed(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'places.json'), cache([{ id: 'pt', name: 'Port Tressler', type: 'Station', system: 'stanton', x: 1e9, y: 0, z: 0 }]));
  fs.writeFileSync(path.join(dir, 'cargo-ships.json'), cache([]));
  fs.writeFileSync(path.join(dir, 'commodities.json'), cache([]));
  fs.writeFileSync(path.join(dir, 'boxes.json'), cache({ 1: [1, 1, 1] }));
}
async function startApp(dir, env) {
  const p = spawn(process.execPath, ['src/app.mjs', '--no-window', '--no-buttons', '--data', dir, '--game-log', 'tests/fixtures/game-log-hauling.log'],
    { stdio: 'pipe', env: { ...process.env, ...env } });
  const lock = path.join(dir, 'desktop', 'app.json');
  for (let i = 0; i < 100 && !fs.existsSync(lock); i++) await new Promise(r => setTimeout(r, 100));
  const { port, token } = JSON.parse(fs.readFileSync(lock, 'utf8'));
  return { p, url: `http://127.0.0.1:${port}/?t=${token}` };
}

test('window: the On top switch is saved and applied, and says what is missing', async ({ page }) => {
  const dir = path.resolve('test-results', 'on-top-app');
  seed(dir);
  const t = tools({ wmctrl: 'exit 0' });
  let app = await startApp(dir, { PATH: t.dir, DISPLAY: ':0', WAYLAND_DISPLAY: '' });
  try {
    await page.goto(app.url);
    await expect(page.locator('#onTop')).not.toBeChecked();
    await page.locator('#onTop').check();
    await expect.poll(() => t.calls()).toContain('wmctrl -F -r Hauling Planner -b add,above');
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'window.json'), 'utf8'))).toEqual({ onTop: true });
    await page.reload();
    await expect(page.locator('#onTop')).toBeChecked();
    await page.locator('#onTop').uncheck();
    await expect.poll(() => t.calls()).toContain('wmctrl -F -r Hauling Planner -b remove,above');
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'window.json'), 'utf8'))).toEqual({ onTop: false });
  } finally { app.p.kill(); }

  // Without wmctrl or xdotool: the setting is kept and the window says what to install.
  const none = tools({});
  app = await startApp(dir, { PATH: none.dir, DISPLAY: ':0', WAYLAND_DISPLAY: '' });
  try {
    await page.goto(app.url);
    await page.locator('#onTop').check();
    await expect(page.locator('#message')).toContainText('install the wmctrl package');
    await expect(page.locator('#onTop')).toBeChecked();
  } finally { app.p.kill(); t.done(); none.done(); }
});
