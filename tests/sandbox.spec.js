// Chromium whose sandbox is blocked (Ubuntu 23.10+ AppArmor, a downloaded Chromium): it refuses to start with
// "No usable sandbox!". The planner then runs it with --no-sandbox, for the MFD pages and for the window.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { findBrowser } from '../src/render.mjs';

/** A stand-in browser that fails like a sandbox-blocked Chromium unless given --no-sandbox, then runs `then`. Like the real
 * one on a slow machine, it takes its time to exit after the fatal message (here 20 s), which the planner must not wait for. */
function blockedBrowser(then) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandbox-test-'));
  const file = path.join(dir, 'chromium');
  fs.writeFileSync(file, `#!/bin/sh
echo "$*" >> "${dir}/calls.log"
case " $* " in *" --no-sandbox "*) ;; *) echo "[1:1:FATAL:zygote_host_impl_linux.cc(144)] No usable sandbox! If you are running on Ubuntu 23.10+ ..." >&2; exec sleep 20;; esac
${then}
`, { mode: 0o755 });
  const calls = () => { try { return fs.readFileSync(path.join(dir, 'calls.log'), 'utf8').trim().split('\n'); } catch { return []; } };
  return { file, calls, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('MFD pages: a sandbox-blocked Chromium is run again without the sandbox, and stays so', async () => {
  const real = findBrowser({ headless: true });
  test.skip(!real, 'needs a Chromium');
  const b = blockedBrowser(`exec "${real.path}" "$@"`);
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'sandbox-png-'));
  try {
    const t0 = Date.now();
    const script = `import { renderPng } from ${JSON.stringify(path.resolve('src/render.mjs'))};
      for (const n of ['a', 'b']) await renderPng('<body style="background:#050;margin:0">MFD', ${JSON.stringify(out)} + '/' + n + '.png', 200, 120);`;
    execFileSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, SC_HAULING_BROWSER: b.file }, stdio: 'pipe', timeout: 90000 });
    for (const n of ['a', 'b']) {
      const png = fs.readFileSync(path.join(out, n + '.png'));
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([200, 120]);
    }
    expect(Date.now() - t0).toBeLessThan(12000); // not held up by the blocked browser's 20 s
    const sandboxed = b.calls().map(c => c.includes('--no-sandbox'));
    expect(sandboxed).toEqual([false, true, true]); // tried once with the sandbox; the second page went straight without
  } finally { b.done(); fs.rmSync(out, { recursive: true, force: true }); }
});

test('window: a sandbox-blocked Chromium is opened again without the sandbox, and the planner keeps running', async () => {
  const b = blockedBrowser('echo $$ >> "$(dirname "$0")/pids"; exec sleep 30');
  const dir = path.resolve('test-results', 'sandbox-window');
  fs.rmSync(dir, { recursive: true, force: true });
  const p = spawn(process.execPath, ['src/app.mjs', '--no-buttons', '--data', dir, '--game-log', 'tests/fixtures/game-log-hauling.log'],
    { stdio: 'pipe', env: { ...process.env, SC_HAULING_BROWSER: b.file, WAYLAND_DISPLAY: '' } });
  let exited = false;
  p.on('exit', () => { exited = true; });
  try {
    const t0 = Date.now();
    await expect.poll(() => b.calls().length, { timeout: 15000 }).toBe(2);
    expect(Date.now() - t0).toBeLessThan(8000); // reopened at once, not after the blocked browser's 20 s
    const [first, second] = b.calls();
    expect(first).toMatch(/--app=http:\/\/127\.0\.0\.1:\d+\/\?t=/);
    expect(first).not.toContain('--no-sandbox');
    expect(second).toContain('--no-sandbox');
    await new Promise(r => setTimeout(r, 6000)); // the first browser's quick exit is not taken for a closed window
    expect(exited).toBe(false);
    expect(fs.readFileSync(path.join(dir, 'desktop', 'app.log'), 'utf8')).toContain('opening the window without it');
  } finally {
    p.kill();
    // Only the stand-in browser this test started (its own pid file).
    let pids = '';
    try { pids = fs.readFileSync(path.join(path.dirname(b.file), 'pids'), 'utf8'); } catch { /* never started */ }
    for (const pid of pids.split(/\s+/).filter(Boolean)) { try { process.kill(Number(pid)); } catch { /* already gone */ } }
    b.done();
  }
});
