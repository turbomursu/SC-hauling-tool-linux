// Unit tests for the Linux hidraw reader (no real devices: synthetic report descriptors and a fake sysfs/dev folder).
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseReportDescriptor, decodeReport, isController, parseUevent, startHidReader } from '../src/hid-linux.mjs';
import { startButtons } from '../src/buttons.mjs';

// Joystick: 44 one-bit buttons, 4 bits of constant padding, X and Y as 16-bit values (optionally behind report ID 1).
const joystick = (reportId = null) => Buffer.from([
  0x05, 0x01, 0x09, 0x04, 0xa1, 0x01, // Usage Page (Generic Desktop), Usage (Joystick), Collection (Application)
  ...(reportId == null ? [] : [0x85, reportId]), // Report ID
  0x05, 0x09, 0x19, 0x01, 0x29, 0x2c, 0x15, 0x00, 0x25, 0x01, 0x75, 0x01, 0x95, 0x2c, 0x81, 0x02, // 44 buttons
  0x75, 0x01, 0x95, 0x04, 0x81, 0x03, // padding (constant)
  0x05, 0x01, 0x09, 0x30, 0x09, 0x31, 0x16, 0x00, 0x00, 0x26, 0xff, 0x0f, 0x75, 0x10, 0x95, 0x02, 0x81, 0x02, // X, Y
  0xc0,
]);
// Buttons split over two reports: report 1 has X and buttons 1-32, report 2 has buttons 33-44 (+4 bits padding).
const splitJoystick = Buffer.from([
  0x05, 0x01, 0x09, 0x04, 0xa1, 0x01,
  0x85, 0x01, 0x09, 0x30, 0x15, 0x00, 0x26, 0xff, 0x00, 0x75, 0x08, 0x95, 0x01, 0x81, 0x02,
  0x05, 0x09, 0x19, 0x01, 0x29, 0x20, 0x15, 0x00, 0x25, 0x01, 0x75, 0x01, 0x95, 0x20, 0x81, 0x02,
  0x85, 0x02, 0x19, 0x21, 0x29, 0x2c, 0x95, 0x0c, 0x81, 0x02, 0x95, 0x04, 0x81, 0x01,
  0xc0,
]);
// Gamepad with an array of two 8-bit button slots (each holds the number of a pressed button 1-8, 0 = none).
const arrayGamepad = Buffer.from([
  0x05, 0x01, 0x09, 0x05, 0xa1, 0x01,
  0x05, 0x09, 0x19, 0x01, 0x29, 0x08, 0x15, 0x01, 0x25, 0x08, 0x75, 0x08, 0x95, 0x02, 0x81, 0x00,
  0xc0,
]);
// Keyboard: not a game controller.
const keyboard = Buffer.from([
  0x05, 0x01, 0x09, 0x06, 0xa1, 0x01, 0x05, 0x07, 0x19, 0xe0, 0x29, 0xe7, 0x15, 0x00, 0x25, 0x01, 0x75, 0x01, 0x95, 0x08, 0x81, 0x02, 0xc0,
]);

/** Report bytes for the joystick: pressed buttons as a 48-bit field, then X and Y. */
function joystickReport(pressed, reportId = null) {
  const bytes = Buffer.alloc(10);
  for (const b of pressed) bytes[(b - 1) >> 3] |= 1 << ((b - 1) & 7);
  bytes.writeUInt16LE(0x800, 6); bytes.writeUInt16LE(0x123, 8);
  return reportId == null ? bytes : Buffer.concat([Buffer.from([reportId]), bytes]);
}

test('hidraw: report descriptor parser finds the button bits, with and without report IDs', () => {
  for (const id of [null, 1]) {
    const d = parseReportDescriptor(joystick(id));
    expect(isController(d)).toBe(true);
    expect(d.applications).toEqual([{ page: 1, usage: 4 }]);
    expect(d.reportIds).toBe(id != null);
    expect([...d.reports.keys()]).toEqual([id ?? 0]);
    const r = d.reports.get(id ?? 0);
    expect(r.vars.length).toBe(44);
    expect(r.vars[0]).toEqual({ bit: 0, size: 1, usage: 1 });
    expect(r.vars[43]).toEqual({ bit: 43, size: 1, usage: 44 });
    expect(d.buttonCount).toBe(44);
    expect(decodeReport(d, joystickReport([1, 9, 20, 44], id))).toEqual({ id: id ?? 0, pressed: [1, 9, 20, 44] });
    expect(decodeReport(d, joystickReport([], id))).toEqual({ id: id ?? 0, pressed: [] });
  }
  expect(isController(parseReportDescriptor(keyboard))).toBe(false);
  expect(parseReportDescriptor(keyboard).reports.size).toBe(0);
});

test('hidraw: buttons split over report IDs and array buttons', () => {
  const d = parseReportDescriptor(splitJoystick);
  expect(d.reports.get(1).vars.map(v => v.bit)).toEqual(Array.from({ length: 32 }, (_, i) => 8 + i)); // after the 8-bit X
  expect(d.reports.get(2).vars.map(v => v.usage)).toEqual(Array.from({ length: 12 }, (_, i) => 33 + i));
  expect(decodeReport(d, Buffer.from([1, 0x7f, 0x01, 0x00, 0x00, 0x80]))).toEqual({ id: 1, pressed: [1, 32] });
  expect(decodeReport(d, Buffer.from([2, 0x01, 0x08]))).toEqual({ id: 2, pressed: [33, 44] });
  expect(decodeReport(d, Buffer.from([3, 0xff]))).toBeNull(); // unknown report

  const g = parseReportDescriptor(arrayGamepad);
  expect(isController(g)).toBe(true);
  expect(g.buttonCount).toBe(8);
  expect(decodeReport(g, Buffer.from([3, 0]))).toEqual({ id: 0, pressed: [3] });
  expect(decodeReport(g, Buffer.from([8, 2]))).toEqual({ id: 0, pressed: [2, 8] });
  expect(decodeReport(g, Buffer.from([0, 0]))).toEqual({ id: 0, pressed: [] });
});

test('hidraw: uevent parsing', () => {
  expect(parseUevent('DRIVER=hid-generic\nHID_ID=0003:00004098:0000BEE1\nHID_NAME=WINWING MFD-1 L\nHID_PHYS=usb-0000:00:14.0-1/input0\n'))
    .toEqual({ vid: '4098', pid: 'bee1', name: 'WINWING MFD-1 L' });
});

/** Fake sysfs + dev folder: each device gets a uevent, a report descriptor and (unless noNode) a FIFO standing in for /dev/hidrawN. */
function fakeRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hidraw-test-'));
  const sys = path.join(root, 'sys'), dev = path.join(root, 'dev');
  fs.mkdirSync(sys); fs.mkdirSync(dev);
  const add = (node, { vid, pid, name, desc, mode = null }) => {
    fs.mkdirSync(path.join(sys, node, 'device'), { recursive: true });
    fs.writeFileSync(path.join(sys, node, 'device', 'uevent'), `HID_ID=0003:0000${vid.toUpperCase()}:0000${pid.toUpperCase()}\nHID_NAME=${name}\n`);
    fs.writeFileSync(path.join(sys, node, 'device', 'report_descriptor'), desc);
    execFileSync('mkfifo', [path.join(dev, node)]);
    if (mode != null) fs.chmodSync(path.join(dev, node), mode);
  };
  return { root, sys, dev, add };
}

const wait = ms => new Promise(r => setTimeout(r, ms));

test('hidraw: fake sysfs enumeration, reading reports and plugging/unplugging', async () => {
  const f = fakeRoot();
  f.add('hidraw0', { vid: '4098', pid: 'bee1', name: 'MFD L', desc: joystick(1) });
  f.add('hidraw1', { vid: '046d', pid: 'c31c', name: 'Keyboard', desc: keyboard });
  const messages = [];
  const reader = startHidReader({ onMessage: m => messages.push(m), sysRoot: f.sys, devRoot: f.dev, pollMs: 5, scanMs: 100000 });
  try {
    expect(messages).toEqual([{ t: 'devices', list: [{ i: 0, name: 'MFD L', vid: '4098', pid: 'bee1', usage: 4, buttons: 44, axes: [], hat: false, path: path.join(f.dev, 'hidraw0') }] }]);
    const w = fs.openSync(path.join(f.dev, 'hidraw0'), fs.constants.O_WRONLY | fs.constants.O_NONBLOCK);
    fs.writeSync(w, joystickReport([5], 1)); await wait(60);
    fs.writeSync(w, joystickReport([5], 1)); await wait(60); // unchanged: no message
    fs.writeSync(w, joystickReport([], 1)); await wait(60);
    fs.closeSync(w);
    expect(messages.slice(1)).toEqual([{ t: 's', i: 0, b: [5] }, { t: 's', i: 0, b: [] }]);

    // Plug a second device, unplug the first.
    f.add('hidraw2', { vid: '4098', pid: 'bee2', name: 'MFD R', desc: joystick() });
    fs.rmSync(path.join(f.sys, 'hidraw0'), { recursive: true });
    messages.length = 0;
    reader.scan();
    expect(messages).toEqual([{ t: 'devices', list: [{ i: 1, name: 'MFD R', vid: '4098', pid: 'bee2', usage: 4, buttons: 44, axes: [], hat: false, path: path.join(f.dev, 'hidraw2') }] }]);
    reader.scan();
    expect(messages.length).toBe(1); // nothing changed
  } finally {
    reader.stop();
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('MFD buttons on Linux: presses of the MFDs only, and a clear message when hidraw is not readable', async () => {
  const f = fakeRoot();
  f.add('hidraw0', { vid: '4098', pid: 'bee1', name: 'MFD L', desc: splitJoystick });
  f.add('hidraw1', { vid: '4098', pid: 'bea8', name: 'Other WinWing', desc: joystick() });
  const presses = [], errors = [], lists = [];
  const reader = startButtons({ 'mfd-l': '4098:bee1', 'mfd-r': '4098:bee2' }, (dev, b) => presses.push(`${dev} ${b}`),
    { onDevices: l => lists.push(l), onError: e => errors.push(e), hid: { sysRoot: f.sys, devRoot: f.dev, pollMs: 5, scanMs: 100000 } });
  try {
    expect(lists).toEqual([['mfd-l']]);
    expect(errors).toEqual([]);
    const w = fs.openSync(path.join(f.dev, 'hidraw0'), fs.constants.O_WRONLY | fs.constants.O_NONBLOCK);
    const send = async bytes => { fs.writeSync(w, Buffer.from(bytes)); await wait(60); };
    await send([1, 0x80, 0, 0, 0, 0]); // state when opened: ignored
    await send([1, 0x80, 0x04, 0, 0, 0]); // button 3
    await send([2, 0x00, 0x08]); // button 44 (other report; button 3 still held)
    await send([1, 0x80, 0, 0, 0, 0]);
    await send([2, 0x00, 0x00]);
    await send([1, 0x80, 0x04, 0, 0, 0]); // button 3 again
    fs.closeSync(w);
    expect(presses).toEqual(['mfd-l button3', 'mfd-l button44', 'mfd-l button3']);

    // The right MFD appears but its node is not readable.
    if (process.getuid?.() !== 0) {
      f.add('hidraw2', { vid: '4098', pid: 'bee2', name: 'MFD R', desc: joystick(), mode: 0o200 });
      reader.scan?.();
    }
  } finally {
    reader.stop();
  }
  if (process.getuid?.() !== 0) {
    expect(errors.length).toBe(1);
    expect(errors[0]).toContain('70-sc-hauling-mfd.rules');
    expect(errors[0]).toContain(path.join(f.dev, 'hidraw2'));
  }
  fs.rmSync(f.root, { recursive: true, force: true });
});
