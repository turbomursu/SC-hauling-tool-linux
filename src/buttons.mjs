// Watches the buttons of every game controller (joysticks, throttles, button boxes, gamepads, the MFDs) through the
// read-only Linux evdev reader (input-linux.mjs). hauling.mjs decides what a press does.
import { startInputReader } from './input-linux.mjs';

/**
 * @param {(device: { key: string, name: string, vid: string, pid: string }, button: string) => void} onPress
 * @param {{ onDevices?: (list: { key: string, name: string, vid: string, pid: string }[]) => void, onError?: (message: string) => void,
 *   input?: { sysRoot?: string, devRoot?: string, pollMs?: number, scanMs?: number } }} [options]
 *   input is passed on to startInputReader (tests point it at a fake sysfs/dev folder).
 */
export function startButtons(onPress, { onDevices = (_list) => {}, onError = (_message) => {}, input = {} } = {}) {
  if (process.platform !== 'linux') { onError('Controller buttons need Linux.'); return { stop() {}, scan() {} }; }
  try {
    return startInputReader({
      ...input, onPress, onDevices,
      onOpenError: e => onError(e.code === 'EACCES' || e.code === 'EPERM'
        ? `No permission to read ${e.name} (${e.path}). Joysticks are normally readable by the logged-in user; if yours is not, `
          + 'add yourself to the input group ("sudo usermod -aG input $USER"), then log out and in again.'
        : `Cannot open ${e.path} (${e.name}): ${e.message}`),
    });
  } catch (e) {
    onError(`Controller reader failed: ${e.message}`);
    return { stop() {}, scan() {} };
  }
}
