// Read-only Linux game-controller reader through evdev (/dev/input/event*), pure Node, no dependencies.
// Joysticks, throttles, button boxes, gamepads and the MFDs: any input device with joystick or gamepad buttons.
// systemd gives the logged-in user read access to joysticks (uaccess), so no udev rule or root is needed.
// Opens the nodes O_RDONLY and never grabs them: the game keeps getting every press.
//
// Buttons are named like the game's: buttonN is HID button usage N. The kernel maps usage N to
// BTN_JOYSTICK/BTN_GAMEPAD/BTN_MISC + N-1 for N ≤ 16 and BTN_TRIGGER_HAPPY1 + N-17 above; buttonOf() undoes that.
import fs from 'node:fs';
import path from 'node:path';

const EV_KEY = 1;
const EVENT_SIZE = 24; // struct input_event on 64-bit: timeval (16), type (2), code (2), value (4)
const RANGES = [[0x100, 0x10f, 0x100], [0x120, 0x12f, 0x120], [0x130, 0x13f, 0x130]]; // BTN_MISC, BTN_JOYSTICK, BTN_GAMEPAD
const HAPPY = [0x2c0, 0x2ff];

/** The game's button name of an evdev key code, or null for keys that are not controller buttons (keyboard, mouse). */
export function buttonOf(code) {
  for (const [lo, hi, base] of RANGES) if (code >= lo && code <= hi) return 'button' + (code - base + 1);
  if (code >= HAPPY[0] && code <= HAPPY[1]) return 'button' + (code - HAPPY[0] + 17);
  return null;
}

/** Parses sysfs capabilities/key (hex words, most significant first) into a bit test. */
export function keyBits(text) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean).reverse().map(w => BigInt('0x' + w));
  return code => { const w = words[Math.floor(code / 64)]; return w != null && ((w >> BigInt(code % 64)) & 1n) === 1n; };
}

/** True when the device has joystick, gamepad or extra (trigger-happy) buttons. Keyboards and mice have none. */
export function isController(capKey) {
  const has = keyBits(capKey);
  for (const [lo, hi] of [[0x120, 0x13f], HAPPY]) for (let c = lo; c <= hi; c++) if (has(c)) return true;
  return false;
}

/** Decodes input_event records; returns [{ code, value }] of key events. */
export function decodeEvents(buf) {
  const out = [];
  for (let o = 0; o + EVENT_SIZE <= buf.length; o += EVENT_SIZE) {
    if (buf.readUInt16LE(o + 16) === EV_KEY) out.push({ code: buf.readUInt16LE(o + 18), value: buf.readInt32LE(o + 20) });
  }
  return out;
}

/** One input_event record (tests use it to stand in for a device). */
export function encodeEvent(type, code, value) {
  const b = Buffer.alloc(EVENT_SIZE);
  b.writeUInt16LE(type, 16); b.writeUInt16LE(code, 18); b.writeInt32LE(value, 20);
  return b;
}

const read = file => { try { return fs.readFileSync(file, 'utf8').trim(); } catch { return ''; } };

/**
 * Starts reading controllers. Rescans every 2 s for plugged/unplugged devices.
 * A device's key is "vvvv:pppp" (USB vendor:product, lower case), with ":<serial>" when it reports one, so two
 * identical sticks without serial numbers share their bindings.
 * @param {{
 *   onPress: (device: { key: string, name: string, vid: string, pid: string }, button: string) => void,
 *   onDevices?: (list: { key: string, name: string, vid: string, pid: string }[]) => void,
 *   onOpenError?: (info: { path: string, name: string, key: string, code: string, message: string }) => void,
 *   sysRoot?: string, devRoot?: string, pollMs?: number, scanMs?: number,
 * }} options  sysRoot/devRoot default to /sys/class/input and /dev/input (tests point them at a temp folder)
 * @returns {{ stop(): void, scan(): void }}
 */
export function startInputReader({ onPress, onDevices = () => {}, onOpenError = () => {},
  sysRoot = '/sys/class/input', devRoot = '/dev/input', pollMs = 10, scanMs = 2000 }) {
  /** @type {Map<string, any>} node (eventN) -> open device */
  const devices = new Map();
  const skipped = new Map(), reported = new Map(); // node -> identity
  let stopped = false, first = true;
  const buffer = Buffer.alloc(EVENT_SIZE * 256);
  const close = d => { d.alive = false; try { fs.closeSync(d.fd); } catch { /* already gone */ } };

  const describe = node => {
    const dir = path.join(sysRoot, node, 'device');
    const name = read(path.join(dir, 'name'));
    const cap = read(path.join(dir, 'capabilities', 'key'));
    if (!name && !cap) return null;
    const vid = read(path.join(dir, 'id', 'vendor')).toLowerCase().padStart(4, '0');
    const pid = read(path.join(dir, 'id', 'product')).toLowerCase().padStart(4, '0');
    const uniq = read(path.join(dir, 'uniq')).replace(/[^\w.-]/g, '');
    let real = dir;
    try { real = fs.realpathSync(dir); } catch { /* fake or racing sysfs */ }
    return { name: name || `${vid}:${pid}`, vid, pid, cap, key: `${vid}:${pid}${uniq ? ':' + uniq : ''}`, identity: `${real}\n${name}\n${vid}:${pid}` };
  };

  const scan = () => {
    if (stopped) return;
    let nodes = [];
    try { nodes = fs.readdirSync(sysRoot).filter(n => /^event\d+$/.test(n)); } catch { /* no input devices */ }
    let changed = first; first = false;
    const present = new Map(), failing = [];
    for (const node of nodes) { const info = describe(node); if (info) present.set(node, info); }
    for (const [node, d] of devices)
      if (!d.alive || present.get(node)?.identity !== d.identity) { close(d); devices.delete(node); changed = true; }
    for (const m of [skipped, reported]) for (const node of [...m.keys()]) if (present.get(node)?.identity !== m.get(node)) m.delete(node);
    for (const [node, info] of present) {
      if (devices.has(node) || skipped.has(node)) continue;
      if (!isController(info.cap)) { skipped.set(node, info.identity); continue; }
      const devPath = path.join(devRoot, node);
      let fd;
      try { fd = fs.openSync(devPath, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK); }
      catch (e) { failing.push({ node, info, error: { path: devPath, name: info.name, key: info.key, code: e.code || '', message: e.message } }); continue; }
      reported.delete(node);
      devices.set(node, { ...info, node, fd, path: devPath, alive: true });
      changed = true;
    }
    if (changed) {
      const seen = new Map();
      for (const d of [...devices.values()].sort((a, b) => a.path.localeCompare(b.path))) if (!seen.has(d.key)) seen.set(d.key, { key: d.key, name: d.name, vid: d.vid, pid: d.pid });
      onDevices([...seen.values()]);
    }
    // Keep retrying a device that cannot be opened, but report it once (and again after a new device list).
    for (const f of failing) {
      if (!changed && reported.get(f.node) === f.info.identity) continue;
      reported.set(f.node, f.info.identity);
      onOpenError(f.error);
    }
  };

  // Non-blocking reads on a timer: blocking reads would each hold a libuv thread-pool thread forever.
  const poll = () => {
    for (const d of devices.values()) {
      for (let n = 0; d.alive && n < 64; n++) {
        let got;
        try { got = fs.readSync(d.fd, buffer, 0, buffer.length, null); }
        catch (e) { if (e.code !== 'EAGAIN' && e.code !== 'EWOULDBLOCK') close(d); break; } // ENODEV: unplugged
        if (got <= 0) break;
        for (const { code, value } of decodeEvents(buffer.subarray(0, got))) {
          const button = value === 1 && buttonOf(code); // 1 = pressed (0 released, 2 autorepeat)
          if (button) onPress({ key: d.key, name: d.name, vid: d.vid, pid: d.pid }, button);
        }
      }
    }
  };

  scan();
  const scanTimer = setInterval(scan, scanMs), pollTimer = setInterval(poll, pollMs);
  scanTimer.unref?.(); pollTimer.unref?.();
  return {
    scan,
    stop() {
      stopped = true;
      clearInterval(scanTimer); clearInterval(pollTimer);
      for (const d of devices.values()) close(d);
      devices.clear();
    },
  };
}
