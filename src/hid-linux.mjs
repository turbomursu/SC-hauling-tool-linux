// Read-only Linux HID game-controller reader through hidraw (pure Node, no dependencies), used for the MFD buttons.
// Enumerates /sys/class/hidraw, parses each report descriptor to find the Button-page (0x09) bits, opens
// joystick/gamepad/multi-axis devices with O_RDONLY (never writes, never grabs) and reports button state.
// Emits the same messages the Windows reader printed as JSON lines:
//   { t: 'devices', list: [{ i, name, vid, pid, usage, buttons, axes: [], hat: false, path }] }
//   { t: 's', i, b: [pressed button usages] }
import fs from 'node:fs';
import path from 'node:path';

const PAGE_DESKTOP = 1, PAGE_BUTTON = 9;
const CONTROLLER_USAGES = [4, 5, 8]; // joystick, gamepad, multi-axis controller

/**
 * @typedef {{ bit: number, size: number, usage: number }} ButtonVar  one button bit (or field) of a variable input
 * @typedef {{ bit: number, size: number, count: number, logicalMin: number, logicalMax: number, usageMin: number, usages: number[] }} ButtonArray
 * @typedef {{ vars: ButtonVar[], arrays: ButtonArray[] }} ReportButtons
 * @typedef {{ page: number, usage: number }} Application
 * @typedef {{ applications: Application[], reportIds: boolean, reports: Map<number, ReportButtons>, buttonCount: number }} Descriptor
 */

const signed = (value, bytes) => bytes === 1 ? (value << 24) >> 24 : bytes === 2 ? (value << 16) >> 16 : value | 0;

/**
 * Parses a HID report descriptor: the top-level application collections and, per input report ID, where the buttons are.
 * @param {Uint8Array} data
 * @returns {Descriptor}
 */
export function parseReportDescriptor(data) {
  /** @type {Descriptor} */
  const out = { applications: [], reportIds: false, reports: new Map(), buttonCount: 0 };
  let g = { page: 0, logicalMin: 0, logicalMax: 0, size: 0, count: 0, id: 0 };
  const stack = [];
  /** @type {{ usages: number[], min: number | null, max: number | null }} */
  let local = { usages: [], min: null, max: null };
  const bitsById = new Map(); // input bit offset per report ID
  let depth = 0;
  // A 4-byte usage carries its own page; shorter ones take the current usage page when the main item is reached.
  const full = (u, bytes) => bytes === 4 ? u >>> 0 : ((g.page << 16) | u) >>> 0;
  const pending = []; // [value, bytes] for usages, resolved at the main item
  let pendingMin = null, pendingMax = null;

  for (let p = 0; p < data.length;) {
    const prefix = data[p];
    if (prefix === 0xfe) { p += 3 + (data[p + 1] ?? 0); continue; } // long item
    const bytes = [0, 1, 2, 4][prefix & 3], type = (prefix >> 2) & 3, tag = prefix >> 4;
    if (p + 1 + bytes > data.length) break;
    let value = 0;
    for (let k = 0; k < bytes; k++) value |= data[p + 1 + k] << (8 * k);
    value >>>= 0;
    p += 1 + bytes;

    if (type === 1) { // global
      if (tag === 0) g.page = value & 0xffff;
      else if (tag === 1) g.logicalMin = signed(value, bytes);
      else if (tag === 2) g.logicalMax = signed(value, bytes);
      else if (tag === 7) g.size = value;
      else if (tag === 8) { g.id = value & 0xff; out.reportIds = true; }
      else if (tag === 9) g.count = value;
      else if (tag === 10) stack.push({ ...g });
      else if (tag === 11 && stack.length) g = stack.pop();
    } else if (type === 2) { // local
      if (tag === 0) pending.push([value, bytes]);
      else if (tag === 1) pendingMin = [value, bytes];
      else if (tag === 2) pendingMax = [value, bytes];
    } else if (type === 0) { // main
      local = {
        usages: pending.map(([v, b]) => full(v, b)),
        min: pendingMin ? full(pendingMin[0], pendingMin[1]) : null,
        max: pendingMax ? full(pendingMax[0], pendingMax[1]) : null,
      };
      if (tag === 10) { // collection
        if (depth === 0 && (value & 0xff) === 1) {
          const u = local.usages[0] ?? local.min ?? 0;
          out.applications.push({ page: u >>> 16, usage: u & 0xffff });
        }
        depth++;
      } else if (tag === 12) depth = Math.max(0, depth - 1);
      else if (tag === 8) { // input
        const start = bitsById.get(g.id) ?? 0, size = g.size, count = g.count;
        bitsById.set(g.id, start + size * count);
        const constant = (value & 1) !== 0, variable = (value & 2) !== 0;
        if (!constant && size > 0 && count > 0) {
          const usageAt = i => local.usages.length ? local.usages[Math.min(i, local.usages.length - 1)]
            : local.min != null ? Math.min(local.min + i, local.max ?? Infinity) : null;
          let report = out.reports.get(g.id);
          const ensure = () => report ??= (out.reports.set(g.id, { vars: [], arrays: [] }), out.reports.get(g.id));
          if (variable) {
            for (let i = 0; i < count; i++) {
              const u = usageAt(i);
              if (u == null || u >>> 16 !== PAGE_BUTTON || (u & 0xffff) === 0) continue;
              ensure().vars.push({ bit: start + i * size, size, usage: u & 0xffff });
              out.buttonCount = Math.max(out.buttonCount, u & 0xffff);
            }
          } else {
            const first = usageAt(0);
            if (first != null && first >>> 16 === PAGE_BUTTON) {
              const usages = local.usages.map(u => u & 0xffff);
              const usageMin = local.min != null ? local.min & 0xffff : 0;
              ensure().arrays.push({ bit: start, size, count, logicalMin: g.logicalMin, logicalMax: g.logicalMax, usageMin, usages });
              const top = usages.length ? Math.max(...usages) : local.max != null ? local.max & 0xffff : 0;
              out.buttonCount = Math.max(out.buttonCount, top);
            }
          }
        }
      }
      pending.length = 0; pendingMin = pendingMax = null;
    }
  }
  return out;
}

/** True when a top-level collection is a Generic Desktop joystick, gamepad or multi-axis controller. */
export const isController = (/** @type {Descriptor} */ d) =>
  d.applications.some(a => a.page === PAGE_DESKTOP && CONTROLLER_USAGES.includes(a.usage));

/** Reads `size` bits (little-endian, LSB first) starting at bit `bit`. */
function bitsAt(/** @type {Uint8Array} */ data, bit, size) {
  let v = 0;
  for (let k = 0; k < size && k < 32; k++) {
    const b = bit + k, byte = data[b >> 3];
    if (byte === undefined) return 0;
    if ((byte >> (b & 7)) & 1) v += 2 ** k;
  }
  return v;
}

/**
 * Decodes one input report into its report ID and pressed button usages (null when the report has no buttons).
 * @param {Descriptor} desc
 * @param {Uint8Array} report  as read from hidraw: with the report ID byte first when the device uses report IDs
 * @returns {{ id: number, pressed: number[] } | null}
 */
export function decodeReport(desc, report) {
  const id = desc.reportIds ? report[0] : 0;
  const layout = desc.reports.get(id);
  if (!layout) return null;
  const data = desc.reportIds ? report.subarray(1) : report;
  const pressed = new Set();
  for (const v of layout.vars) if (bitsAt(data, v.bit, v.size)) pressed.add(v.usage);
  for (const a of layout.arrays) {
    for (let i = 0; i < a.count; i++) {
      let raw = bitsAt(data, a.bit + i * a.size, a.size);
      if (a.logicalMin < 0 && a.size < 32 && raw >= 2 ** (a.size - 1)) raw -= 2 ** a.size;
      if (raw < a.logicalMin || raw > a.logicalMax) continue;
      const index = raw - a.logicalMin;
      const usage = a.usages.length ? a.usages[Math.min(index, a.usages.length - 1)] : a.usageMin + index;
      if (usage) pressed.add(usage);
    }
  }
  return { id, pressed: [...pressed].sort((x, y) => x - y) };
}

/** Reads HID_ID (bus:vendor:product) and HID_NAME from a hidraw node's device/uevent. */
export function parseUevent(/** @type {string} */ text) {
  const get = key => (text.match(new RegExp(`^${key}=(.*)$`, 'm')) || [])[1]?.trim() ?? '';
  const id = get('HID_ID').split(':');
  const hex = s => (parseInt(s || '0', 16) & 0xffff).toString(16).padStart(4, '0');
  return { vid: hex(id[1]), pid: hex(id[2]), name: get('HID_NAME') };
}

/**
 * Starts reading HID controllers. Rescans every 2 s for plugged/unplugged devices.
 * @param {{
 *   onMessage: (message: any) => void,
 *   onOpenError?: (info: { path: string, vid: string, pid: string, name: string, code: string, message: string }) => void,
 *   filter?: (info: { vid: string, pid: string, name: string }) => boolean,
 *   sysRoot?: string, devRoot?: string, pollMs?: number, scanMs?: number,
 * }} options  sysRoot/devRoot default to /sys/class/hidraw and /dev (tests point them at a temp folder)
 * @returns {{ stop(): void, scan(): void }}
 */
export function startHidReader({ onMessage, onOpenError = () => {}, filter = () => true,
  sysRoot = '/sys/class/hidraw', devRoot = '/dev', pollMs = 10, scanMs = 2000 }) {
  /** @type {Map<string, any>} key: hidraw name */
  const devices = new Map();
  const skipped = new Map(); // node -> identity of a device that is not a controller / filtered out
  const reported = new Map(); // node -> identity whose open error was already reported
  let nextId = 0, stopped = false, first = true;
  const buffer = Buffer.alloc(16384);

  const close = d => { d.alive = false; try { fs.closeSync(d.fd); } catch { /* already gone */ } };

  const identity = node => {
    const dir = path.join(sysRoot, node);
    let real = dir;
    try { real = fs.realpathSync(path.join(dir, 'device')); } catch { /* fake or racing sysfs */ }
    let uevent = '';
    try { uevent = fs.readFileSync(path.join(dir, 'device', 'uevent'), 'utf8'); } catch { return null; }
    return { key: real + '\n' + uevent, uevent };
  };

  const scan = () => {
    if (stopped) return;
    let nodes = [];
    try { nodes = fs.readdirSync(sysRoot).filter(n => /^hidraw\d+$/.test(n)); } catch { /* no hidraw at all */ }
    let changed = first; first = false;
    const present = new Map(), failing = [];
    for (const node of nodes) { const id = identity(node); if (id) present.set(node, id); }
    for (const [node, d] of devices)
      if (!d.alive || present.get(node)?.key !== d.key) { close(d); devices.delete(node); changed = true; }
    for (const node of [...skipped.keys()]) if (present.get(node)?.key !== skipped.get(node)) skipped.delete(node);
    for (const node of [...reported.keys()]) if (present.get(node)?.key !== reported.get(node)) reported.delete(node);
    for (const [node, { key, uevent }] of present) {
      if (devices.has(node) || skipped.has(node)) continue;
      const info = parseUevent(uevent);
      if (!filter(info)) { skipped.set(node, key); continue; }
      let desc;
      try { desc = parseReportDescriptor(fs.readFileSync(path.join(sysRoot, node, 'device', 'report_descriptor'))); }
      catch { skipped.set(node, key); continue; }
      if (!isController(desc)) { skipped.set(node, key); continue; }
      const devPath = path.join(devRoot, node);
      let fd;
      try { fd = fs.openSync(devPath, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK); }
      catch (e) {
        failing.push({ node, key, error: { path: devPath, ...info, code: e.code || '', message: e.message } });
        continue;
      }
      reported.delete(node);
      const appl = desc.applications.find(a => a.page === PAGE_DESKTOP && CONTROLLER_USAGES.includes(a.usage));
      devices.set(node, { id: nextId++, node, key, fd, desc, ...info, usage: appl.usage, path: devPath, byReport: new Map(), last: null, alive: true });
      changed = true;
    }
    // Announce devices before their first state so every state message refers to a known device.
    if (changed) onMessage({ t: 'devices', list: [...devices.values()].sort((a, b) => a.path.localeCompare(b.path))
      .map(d => ({ i: d.id, name: d.name, vid: d.vid, pid: d.pid, usage: d.usage, buttons: d.desc.buttonCount, axes: [], hat: false, path: d.path })) });
    // Keep retrying a device that cannot be opened (a udev rule may be installed meanwhile), but report it once,
    // and again after a device list (a listener may treat a new device list as "all fine").
    for (const f of failing) {
      if (!changed && reported.get(f.node) === f.key) continue;
      reported.set(f.node, f.key);
      onOpenError(f.error);
    }
  };

  const handle = (d, report) => {
    const state = decodeReport(d.desc, report);
    if (!state) return;
    d.byReport.set(state.id, state.pressed);
    const all = [...new Set([...d.byReport.values()].flat())].sort((x, y) => x - y);
    const line = all.join(',');
    if (line === d.last) return;
    d.last = line;
    onMessage({ t: 's', i: d.id, b: all });
  };

  // Non-blocking reads on a timer: blocking reads would each hold a libuv thread-pool thread forever.
  const poll = () => {
    for (const d of devices.values()) {
      for (let n = 0; d.alive && n < 256; n++) {
        let got;
        try { got = fs.readSync(d.fd, buffer, 0, buffer.length, null); }
        catch (e) { if (e.code !== 'EAGAIN' && e.code !== 'EWOULDBLOCK') close(d); break; } // ENODEV/EIO: unplugged
        if (got <= 0) break;
        handle(d, buffer.subarray(0, got));
      }
    }
  };

  scan();
  const scanTimer = setInterval(scan, scanMs);
  const pollTimer = setInterval(poll, pollMs);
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
