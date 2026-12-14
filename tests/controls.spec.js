// Controller buttons: the evdev reader (a fake sysfs and /dev/input with FIFOs, no real devices), the bindings in
// controls.json, and the window following a joystick button.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { buttonOf, isController, keyBits, decodeEvents, encodeEvent, startInputReader } from '../src/input-linux.mjs';
import { startButtons } from '../src/buttons.mjs';

const EV_KEY = 1, EV_SYN = 0, BTN_TRIGGER = 0x120, BTN_SOUTH = 0x130, BTN_TRIGGER_HAPPY1 = 0x2c0, KEY_A = 30, BTN_LEFT = 0x110;
/** sysfs capabilities/key text for these key codes: 64-bit hex words, most significant first. */
const capKey = codes => {
  const words = [];
  for (const c of codes) { const i = Math.floor(c / 64); while (words.length <= i) words.push(0n); words[i] |= 1n << BigInt(c % 64); }
  return words.reverse().map(w => w.toString(16)).join(' ');
};
const range = (from, n) => Array.from({ length: n }, (_, i) => from + i);
// A 44-button joystick as the kernel shows it: buttons 1-16 at BTN_TRIGGER.., 17-44 at BTN_TRIGGER_HAPPY1..
const JOYSTICK = capKey([...range(BTN_TRIGGER, 16), ...range(BTN_TRIGGER_HAPPY1, 28)]);
const press = (code, value = 1) => Buffer.concat([encodeEvent(EV_KEY, code, value), encodeEvent(EV_SYN, 0, 0)]);

/** Fake /sys/class/input and /dev/input: each device gets name, id, uniq, capabilities and a FIFO for its event node. */
function fakeRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'input-test-'));
  const sys = path.join(root, 'sys'), dev = path.join(root, 'dev');
  fs.mkdirSync(sys); fs.mkdirSync(dev);
  const add = (node, { vid, pid, name, cap, uniq = '', mode = null }) => {
    const d = path.join(sys, node, 'device');
    fs.mkdirSync(path.join(d, 'id'), { recursive: true }); fs.mkdirSync(path.join(d, 'capabilities'));
    fs.writeFileSync(path.join(d, 'name'), name + '\n'); fs.writeFileSync(path.join(d, 'uniq'), uniq + '\n');
    fs.writeFileSync(path.join(d, 'id', 'vendor'), vid + '\n'); fs.writeFileSync(path.join(d, 'id', 'product'), pid + '\n');
    fs.writeFileSync(path.join(d, 'capabilities', 'key'), cap + '\n');
    execFileSync('mkfifo', [path.join(dev, node)]);
    if (mode != null) fs.chmodSync(path.join(dev, node), mode);
  };
  const writer = node => fs.openSync(path.join(dev, node), fs.constants.O_WRONLY | fs.constants.O_NONBLOCK);
  return { root, sys, dev, add, writer, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}
const wait = ms => new Promise(r => setTimeout(r, ms));

test('evdev: key codes are the game\'s button numbers; keyboards and mice are not controllers', () => {
  expect([buttonOf(BTN_TRIGGER), buttonOf(BTN_TRIGGER + 15), buttonOf(BTN_TRIGGER_HAPPY1), buttonOf(BTN_TRIGGER_HAPPY1 + 27)]).toEqual(['button1', 'button16', 'button17', 'button44']);
  expect([buttonOf(BTN_SOUTH), buttonOf(0x100), buttonOf(KEY_A), buttonOf(BTN_LEFT)]).toEqual(['button1', 'button1', null, null]);
  expect(isController(JOYSTICK)).toBe(true);
  expect(isController(capKey([BTN_SOUTH, BTN_SOUTH + 1]))).toBe(true); // gamepad
  expect(isController(capKey(range(KEY_A, 20)))).toBe(false); // keyboard
  expect(isController(capKey([BTN_LEFT, BTN_LEFT + 1]))).toBe(false); // mouse
  expect(keyBits('1 0')(64)).toBe(true);
  expect(decodeEvents(Buffer.concat([press(BTN_TRIGGER + 4), press(BTN_TRIGGER + 4, 0)]))).toEqual([{ code: 0x124, value: 1 }, { code: 0x124, value: 0 }]);
});

test('evdev reader: controllers only, presses (not releases or repeats), plugging and a clear permission message', async () => {
  const f = fakeRoot();
  f.add('event0', { vid: '044f', pid: 'b10a', name: 'Thrustmaster T.16000M', cap: JOYSTICK });
  f.add('event1', { vid: '046d', pid: 'c31c', name: 'Keyboard', cap: capKey(range(KEY_A, 20)) });
  f.add('event2', { vid: '4098', pid: 'bee1', name: 'WinWing MFD1-L', cap: JOYSTICK, uniq: 'SN 12' });
  const presses = [], lists = [], errors = [];
  const r = startButtons((d, b) => presses.push(`${d.key} ${b}`), { onDevices: l => lists.push(l), onError: e => errors.push(e),
    input: { sysRoot: f.sys, devRoot: f.dev, pollMs: 5, scanMs: 100000 } });
  try {
    expect(lists).toEqual([[{ key: '044f:b10a', name: 'Thrustmaster T.16000M', vid: '044f', pid: 'b10a' }, { key: '4098:bee1:SN12', name: 'WinWing MFD1-L', vid: '4098', pid: 'bee1' }]]);
    const w = f.writer('event0'), m = f.writer('event2');
    fs.writeSync(w, Buffer.concat([press(BTN_TRIGGER + 2), press(BTN_TRIGGER + 2, 2), press(BTN_TRIGGER + 2, 0), press(KEY_A)])); await wait(50);
    fs.writeSync(m, press(BTN_TRIGGER_HAPPY1 + 3)); await wait(50);
    fs.closeSync(w); fs.closeSync(m);
    expect(presses).toEqual(['044f:b10a button3', '4098:bee1:SN12 button20']);
    if (process.getuid?.() !== 0) {
      f.add('event3', { vid: '231d', pid: '0200', name: 'VKB Gladiator', cap: JOYSTICK, mode: 0o200 });
      r.scan();
      expect(errors.length).toBe(1);
      expect(errors[0]).toContain('No permission to read VKB Gladiator');
      expect(errors[0]).toContain('input group');
      r.scan();
      expect(errors.length).toBe(1); // reported once
    }
    fs.rmSync(path.join(f.sys, 'event0'), { recursive: true }); // unplugged
    r.scan();
    expect(lists.at(-1).map(d => d.key)).toEqual(['4098:bee1:SN12']);
  } finally { r.stop(); f.done(); }
});

test('evdev reader: one device key for a controller with several event nodes', () => {
  const f = fakeRoot();
  f.add('event4', { vid: '3344', pid: '0194', name: 'VPC Throttle', cap: JOYSTICK });
  f.add('event5', { vid: '3344', pid: '0194', name: 'VPC Throttle', cap: capKey(range(BTN_TRIGGER_HAPPY1, 8)) });
  const lists = [];
  const r = startInputReader({ onPress: () => {}, onDevices: l => lists.push(l), sysRoot: f.sys, devRoot: f.dev, scanMs: 100000 });
  try { expect(lists).toEqual([[{ key: '3344:0194', name: 'VPC Throttle', vid: '3344', pid: '0194' }]]); }
  finally { r.stop(); f.done(); }
});

// ---- bindings (hauling.mjs) ----
const now = new Date().toISOString();
const cache = data => JSON.stringify({ fetched: now, data });
function seed(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'mfd'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'places.json'), cache([
    { id: 'pt', name: 'Port Tressler', type: 'Station', system: 'stanton', x: 1e9, y: 0, z: 0 },
    { id: 'rs', name: 'Ruin Station', type: 'Station', system: 'pyro', x: 5e9, y: 0, z: 0 },
    { id: 'eh', name: 'Everus Harbor', type: 'Station', system: 'stanton', x: 2e9, y: 0, z: 0 },
  ]));
  fs.writeFileSync(path.join(dir, 'cargo-ships.json'), cache([{ name: 'Raft', slug: 'argo-raft', capacity: 192, grids: [{ w: 8, h: 2, l: 12, scu: 192, maxBox: 16, external: true }] }]));
  fs.writeFileSync(path.join(dir, 'commodities.json'), cache(['Scrap', 'Hydrogen Fuel', 'Stims']));
  fs.writeFileSync(path.join(dir, 'boxes.json'), cache({ 1: [1, 1, 1], 2: [1, 1, 2], 4: [2, 1, 2], 8: [2, 2, 2], 16: [2, 2, 4], 24: [2, 2, 6], 32: [2, 2, 8] }));
  fs.writeFileSync(path.join(dir, 'overrides.json'), JSON.stringify({ ship: 'argo-raft', manual: [{ id: 'k1', title: 'Mine', cargo: 'Stims', scu: 4, from: 'Everus Harbor', to: 'Port Tressler' }] }));
}
const LOG_FILE = 'tests/fixtures/game-log-hauling.log';

test('bindings: press to assign, then the button drives both MFDs and the window, or one MFD; MFD bezel buttons come first', async () => {
  const { createHauling, MARKERS } = await import('../src/hauling.mjs');
  const data = path.resolve('test-results', 'controls-bindings'), out = path.join(data, 'mfd');
  seed(data);
  fs.writeFileSync(path.join(out, 'settings.json'), JSON.stringify({ haulingButtons: { 'mfd-l': { next: 'button14' } } }));
  const windowActions = [];
  const h = createHauling({ data, out, buttons: false, render: async () => {}, onWindowAction: a => windowActions.push(a) });
  await h.update({ gameLog: LOG_FILE, logText: fs.readFileSync(LOG_FILE, 'utf8'), markers: { 'mfd-l': MARKERS, 'mfd-r': MARKERS }, spacing: 0.15, size: 768 }, true);
  const stick = { key: '044f:b10a', name: 'T.16000M', vid: '044f', pid: 'b10a' }, mfdL = { key: '4098:bee1', name: 'MFD L', vid: '4098', pid: 'bee1' };
  expect(h.plan.stops.length).toBeGreaterThan(2);

  // Unbound buttons do nothing; assigning takes the next press of any controller.
  expect(h.input(stick, 'button3')).toBe(false);
  h.controls.capture('next', 'all');
  expect(h.controls.state.capturing).toEqual({ action: 'next', target: 'all' });
  expect(h.input(stick, 'button3')).toBe(true);
  expect(h.controls.state.capturing).toBe(null);
  expect(JSON.parse(fs.readFileSync(path.join(data, 'controls.json'), 'utf8'))).toEqual({ bindings: [{ device: '044f:b10a', name: 'T.16000M', button: 'button3', action: 'next', target: 'all' }] });
  expect(Object.values(h.views).map(v => v.stop)).toEqual([0, 0]); // assigning did not act

  // All: both MFDs and the window.
  h.input(stick, 'button3');
  expect(Object.values(h.views).map(v => v.stop)).toEqual([1, 1]);
  expect(windowActions).toEqual(['next']);

  // One MFD only; the window is not told.
  h.controls.retarget('044f:b10a', 'button3', 'mfd-r');
  h.input(stick, 'button3');
  expect([h.views['mfd-l'].stop, h.views['mfd-r'].stop]).toEqual([1, 2]);
  expect(windowActions).toEqual(['next']);

  // A button keeps one action: assigning it again replaces the old one.
  h.controls.capture('prev', 'all'); h.input(stick, 'button3');
  expect(h.controls.state.bindings).toEqual([{ device: '044f:b10a', name: 'T.16000M', button: 'button3', action: 'prev', target: 'all' }]);

  // An MFD's bezel button keeps its own action; its other buttons can be bound like any controller's.
  h.controls.capture('layerUp', 'mfd-l'); h.input(mfdL, 'button14');
  h.input(mfdL, 'button14');
  expect(h.views['mfd-l'].stop).toBe(2); // bezel Next, not the binding
  h.controls.capture('prev', 'all'); h.input(mfdL, 'button1');
  h.input(mfdL, 'button1');
  expect([h.views['mfd-l'].stop, h.views['mfd-r'].stop]).toEqual([1, 1]);

  // Done runs once (on the left MFD's stop: Ruin Station, two drop-offs), not in the window as well.
  h.input(mfdL, 'button1');
  expect([h.views['mfd-l'].stop, h.views['mfd-r'].stop]).toEqual([0, 0]);
  h.controls.capture('done', 'all'); h.input(stick, 'button5');
  h.input(stick, 'button5');
  expect(JSON.parse(fs.readFileSync(path.join(data, 'overrides.json'), 'utf8')).done).toHaveLength(2);
  expect(h.message.text).toContain('Stop 1 marked done: Ruin Station');
  expect(windowActions).not.toContain('done');

  h.controls.clear('044f:b10a', 'button5');
  expect(h.controls.state.bindings.map(b => b.button)).toEqual(['button3', 'button14', 'button1']);
  expect(() => h.controls.capture('fly', 'all')).toThrow('Unknown');
  h.stop();
});

test('bindings in window mode: the window does the navigation and Done', async () => {
  const { createHauling } = await import('../src/hauling.mjs');
  const data = path.resolve('test-results', 'controls-window');
  seed(data);
  fs.writeFileSync(path.join(data, 'controls.json'), JSON.stringify({ bindings: [
    { device: '044f:b10a', name: 'T.16000M', button: 'button1', action: 'done', target: 'all' },
    { device: '044f:b10a', name: 'T.16000M', button: 'button2', action: 'next', target: 'mfd-r' }, // no MFDs here: ignored
  ] }));
  const windowActions = [];
  const h = createHauling({ data, out: path.join(data, 'desktop'), devs: {}, buttons: false, render: async () => {}, onWindowAction: a => windowActions.push(a) });
  const stick = { key: '044f:b10a', name: 'T.16000M', vid: '044f', pid: 'b10a' };
  h.input(stick, 'button1'); h.input(stick, 'button2');
  expect(windowActions).toEqual(['done']);
  h.stop();
});

// ---- the window ----
test('window: Controls dialog binds a joystick button by pressing it, and the button then moves the window to the next stop', async ({ page }) => {
  const dir = path.resolve('test-results', 'controls-app');
  seed(dir);
  const f = fakeRoot();
  f.add('event7', { vid: '044f', pid: 'b10a', name: 'Thrustmaster T.16000M', cap: JOYSTICK });
  const p = spawn(process.execPath, ['src/app.mjs', '--no-window', '--data', dir, '--game-log', LOG_FILE],
    { stdio: 'pipe', env: { ...process.env, SC_HAULING_INPUT_SYS: f.sys, SC_HAULING_INPUT_DEV: f.dev } });
  try {
    const lock = path.join(dir, 'desktop', 'app.json');
    for (let i = 0; i < 100 && !fs.existsSync(lock); i++) await wait(100);
    const { port, token } = JSON.parse(fs.readFileSync(lock, 'utf8'));
    await page.goto(`http://127.0.0.1:${port}/?t=${token}`);
    await expect(page.locator('#stopInfo')).toContainText('Stop 1 of');

    await page.getByRole('button', { name: 'Controls…' }).click();
    await expect(page.locator('#ctlDevices')).toHaveText('Controllers found: Thrustmaster T.16000M.');
    await expect(page.locator('#ctlRows')).toContainText('No buttons yet.');
    await expect(page.locator('#ctlDialog .for').first()).toBeHidden(); // window mode: no MFD targets
    await expect(page.locator('#ctlAction option[value="toggle"]')).toHaveCount(0);
    await page.locator('#ctlAction').selectOption('next');
    await page.locator('#ctlPress').click();
    await expect(page.locator('#ctlPress')).toHaveText('Press a controller button… (click to cancel)');
    const w = f.writer('event7');
    fs.writeSync(w, press(BTN_TRIGGER + 6)); fs.writeSync(w, press(BTN_TRIGGER + 6, 0));
    await expect(page.locator('#ctlRows')).toContainText('Next stop');
    await expect(page.locator('#ctlRows')).toContainText('Button 7 on Thrustmaster T.16000M');
    await expect(page.locator('#ctlPress')).toHaveText('Press a button…');
    await expect(page.locator('#stopInfo')).toContainText('Stop 1 of'); // assigning does not act
    await page.locator('#ctlDialog button[value="close"]').click();

    fs.writeSync(w, press(BTN_TRIGGER + 6));
    await expect(page.locator('#stopInfo')).toContainText('Stop 2 of');
    fs.writeSync(w, press(BTN_TRIGGER + 6, 0)); fs.writeSync(w, press(BTN_TRIGGER + 6));
    await expect(page.locator('#stopInfo')).toContainText('Stop 3 of');
    fs.closeSync(w);

    await page.getByRole('button', { name: 'Controls…' }).click();
    await page.locator('#ctlRows button[title="Remove"]').click();
    await expect(page.locator('#ctlRows')).toContainText('No buttons yet.');
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'controls.json'), 'utf8')).bindings).toEqual([]);
  } finally { p.kill(); f.done(); }
});
