// Watches the MFDs' buttons through the read-only Linux hidraw reader (hid-linux.mjs).
// Only button presses of the two MFDs (matched by USB VID:PID from mfds.json) are reported.
import { startHidReader } from './hid-linux.mjs';

export const UDEV_RULE = '70-sc-hauling-mfd.rules';

// HID button usage N is the game's buttonN. Takes the reader's messages as JSON lines or as objects.
export function makeHidParser(usbByDev, onPress, onDevices = (_list) => {}) {
  const devOf = new Map(), down = new Map();
  let listedAt = 0;
  return (/** @type {string | object} */ line, now = Date.now()) => {
    let m = line;
    if (typeof line === 'string') try { m = JSON.parse(line); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (m.t === 'devices' && Array.isArray(m.list)) {
      devOf.clear(); down.clear(); listedAt = now;
      for (const d of m.list) {
        const usb = `${d.vid}:${d.pid}`.toLowerCase();
        const dev = Object.keys(usbByDev).find(k => usbByDev[k] === usb);
        if (dev) devOf.set(d.i, dev);
      }
      onDevices([...new Set(devOf.values())]);
    } else if (m.t === 's' && devOf.has(m.i)) {
      const pressed = new Set(m.b || []), before = down.get(m.i);
      down.set(m.i, pressed);
      // Interfaces report their state when opened; a quiet one first reports on its first press.
      if (!before && now - listedAt < 1500) return;
      for (const b of pressed) if (!before?.has(b)) onPress(devOf.get(m.i), 'button' + b);
    }
  };
}

// usbByDev: { 'mfd-l': '4098:bee1', ... } (mfds.json).
// options.hid is passed on to startHidReader (tests use it to point at a fake sysfs/dev folder).
export function startButtons(usbByDev, onPress, { onDevices = (_list) => {}, onError = (_message) => {}, hid = {} } = {}) {
  if (process.platform !== 'linux') { onError('MFD buttons need Linux (hidraw).'); return { stop() {} }; }
  const parse = makeHidParser(usbByDev, onPress, onDevices);
  const wanted = new Set(Object.values(usbByDev).map(u => String(u).toLowerCase()));
  try {
    return startHidReader({
      ...hid,
      filter: d => wanted.has(`${d.vid}:${d.pid}`),
      onMessage: m => parse(m),
      onOpenError: e => onError(e.code === 'EACCES' || e.code === 'EPERM'
        ? `No permission to read ${e.name || 'the MFD'} (${e.path}). Install the udev rule: copy ${UDEV_RULE} to /etc/udev/rules.d/, `
          + 'run "sudo udevadm control --reload-rules && sudo udevadm trigger", then unplug and replug the MFDs.'
        : `Cannot open ${e.path} (${e.name || e.vid + ':' + e.pid}): ${e.message}`),
    });
  } catch (e) {
    onError(`MFD button reader failed: ${e.message}`);
    return { stop() {} };
  }
}
