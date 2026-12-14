// Keeps the planner window above other windows ("always on top"), through the X11 window state _NET_WM_STATE_ABOVE.
// A Chromium app window cannot ask for this itself, so the planner sets it from outside with wmctrl or xdotool.
// X11 only: on a Wayland desktop the window has to run through XWayland (app.mjs starts it with --ozone-platform=x11
// when the setting is on); GNOME, KDE and most X11 window managers honour the state.
import { execFile } from 'node:child_process';
import { findTool } from './ocr.mjs';

export const WINDOW_TITLE = 'Hauling Planner'; // app.html's <title>: the window is found by this exact title

const run = (file, args, env) => new Promise(res => execFile(file, args, { env, timeout: 5000 }, (e, out, err) => res({ ok: !e, out: String(out || ''), err: String(err || e?.message || '') })));

/** Sets or clears "on top" once. → { ok, error } (error: why not; no window yet is 'not-found'). */
export async function setOnTopOnce(on, { title = WINDOW_TITLE, env = process.env } = {}) {
  if (!env.DISPLAY) return { ok: false, error: 'no-x11' };
  const wmctrl = findTool('wmctrl', env), xdotool = findTool('xdotool', env);
  if (wmctrl) {
    const r = await run(wmctrl, ['-F', '-r', title, '-b', `${on ? 'add' : 'remove'},above`], env);
    return r.ok ? { ok: true, error: '' } : { ok: false, error: 'not-found' };
  }
  if (xdotool) {
    const found = await run(xdotool, ['search', '--name', `^${title}$`], env);
    const ids = found.out.split(/\s+/).filter(id => /^\d+$/.test(id));
    if (!ids.length) return { ok: false, error: 'not-found' };
    for (const id of ids) {
      const r = await run(xdotool, ['windowstate', on ? '--add' : '--remove', 'ABOVE', id], env);
      if (!r.ok) return { ok: false, error: 'xdotool: ' + r.err.trim().split('\n')[0] };
    }
    return { ok: true, error: '' };
  }
  return { ok: false, error: 'no-tool' };
}

/** Retries until the window has appeared (it gets its title when the page has loaded). */
export async function setOnTop(on, { title = WINDOW_TITLE, env = process.env, tries = 30, every = 500 } = {}) {
  let r = { ok: false, error: 'not-found' };
  for (let i = 0; i < tries; i++) {
    r = await setOnTopOnce(on, { title, env });
    if (r.ok || r.error !== 'not-found') return r;
    await new Promise(res => setTimeout(res, every));
  }
  return r;
}

/** The message for a failed setOnTop. */
export function onTopProblem(error, { wayland = false } = {}) {
  if (error === 'no-tool') return 'Always on top needs wmctrl (or xdotool): install the wmctrl package.';
  if (error === 'no-x11') return 'Always on top needs X11 or XWayland; this desktop has neither. Use your desktop\'s own "keep above" setting instead.';
  if (error === 'not-found') return wayland
    ? 'The planner window was not found. On Wayland it is kept on top only after a restart: close the planner and open it again.'
    : 'The planner window was not found, so it could not be put on top.';
  return 'Always on top failed: ' + error;
}
