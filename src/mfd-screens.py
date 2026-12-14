#!/usr/bin/env python3
"""Shows the planner's MFD pages (hauling-l.png, hauling-r.png) full screen on the MFD screens, and the tray icon.

Started by app.mjs in MFD mode; ends when the program ends. Never takes the keyboard focus from the game.

    python3 src/mfd-screens.py --out DIR --app-pid N [--icon PNG]

  --out      the folder with the pages, settings.json (screens: { L: 'auto'|'none'|'X,Y,W,H', R: ... }) and the flags
  --app-pid  the program; this ends when it does
  --icon     an image file for the tray icon (PNG or SVG); default: a stock icon of the theme

Writes screens.json ({screens:[{key,name,width,height,x,y,primary,portrait}], used:{L,R}}) for the planner window, and
auto-screens.json (the last two portrait screens Auto used, so that one portrait screen keeps its role).
Tray: Open planner window (writes open.flag), Exit (writes exit.flag, then this ends; the program sees the flag and ends).

Needs GTK 3 through PyGObject (Debian/Ubuntu: python3-gi gir1.2-gtk-3.0) and, for the tray, Ayatana AppIndicator
(gir1.2-ayatanaappindicator3-0.1) or AppIndicator (gir1.2-appindicator3-0.1). Without either there is no tray icon;
one line on stderr says so, and the planner window's Exit / closing the program still works.

Limits of the windowing system:
- X11 (and XWayland): the page windows are undecorated, kept above, left out of the taskbar and pager, never take the
  focus, and are moved and sized to the screen's X,Y,W,H. Some window managers ignore keep-above or the focus hint.
- Wayland: an application cannot place its windows by coordinates, nor keep them above others or out of the taskbar;
  the compositor decides. The windows are therefore made full screen on the chosen monitor (fullscreen_on_monitor),
  which GNOME and KDE honour; others may not. A full-screen window there can still appear in task switchers.
  So when both are available (WAYLAND_DISPLAY and DISPLAY set), GTK's X11 backend (XWayland) is used by default, which
  keeps the placement and keep-above hints on most compositors. SC_HAULING_GDK_BACKEND=wayland forces native Wayland.
- Screen keys ("X,Y,W,H") are GDK's monitor geometry in logical pixels (the physical size divided by the monitor's
  scale), the same numbers the windows are placed with.
"""
import argparse
import json
import os
import signal
import sys

ROLES = {'L': {'name': 'MFD LEFT', 'png': 'hauling-l.png'}, 'R': {'name': 'MFD RIGHT', 'png': 'hauling-r.png'}}


# ---- plain logic (no display needed) ----

def screen_key(x, y, w, h):
    return f'{x},{y},{w},{h}'


def make_screen(index, name, x, y, w, h, primary):
    return {'index': index, 'key': screen_key(x, y, w, h), 'name': name, 'width': w, 'height': h, 'x': x, 'y': y,
            'primary': bool(primary), 'portrait': h > w}


def read_json(path, fallback=None):
    try:
        with open(path, encoding='utf-8-sig') as f:
            return json.load(f)
    except (OSError, ValueError):
        return fallback


def read_choices(settings_file):
    """The screen chosen for each MFD in the window: 'auto' (default), 'none' or a screen key."""
    s = read_json(settings_file, {})
    screens = s.get('screens') if isinstance(s, dict) else None
    out = {}
    for r in ROLES:
        c = screens.get(r) if isinstance(screens, dict) else None
        out[r] = c if isinstance(c, str) and c else 'auto'
    return out


def pick_targets(screens, choices, saved):
    """Screens chosen in the window, else (Auto) the portrait screens left to right; one portrait screen keeps its last
    role (saved: auto-screens.json's {L,R}). Returns ({role: screen}, the {L,R} to save in auto-screens.json or None)."""
    targets, taken, auto = {}, set(), []
    for r in ROLES:
        c = choices.get(r, 'auto')
        if c == 'none':
            continue
        if c == 'auto':
            auto.append(r)
            continue
        s = next((s for s in screens if s['key'] == c), None)
        if s and s['index'] not in taken:
            targets[r] = s
            taken.add(s['index'])
    portrait = sorted((s for s in screens if s['portrait'] and s['index'] not in taken), key=lambda s: (s['x'], s['y']))
    save = None
    if len(auto) == 1:
        if portrait:
            targets[auto[0]] = portrait[0] if auto[0] == 'L' else portrait[-1]
    elif len(auto) == 2:
        if len(portrait) >= 2:
            targets['L'], targets['R'] = portrait[0], portrait[1]
            save = {'L': portrait[0]['key'], 'R': portrait[1]['key']}
        elif len(portrait) == 1 and isinstance(saved, dict):
            for r in ('L', 'R'):
                if saved.get(r) == portrait[0]['key']:
                    targets[r] = portrait[0]
    return targets, save


def screens_json(screens, targets):
    keys = ('key', 'name', 'width', 'height', 'x', 'y', 'primary', 'portrait')
    value = {'screens': [{k: s[k] for k in keys} for s in screens],
             'used': {r: (targets[r]['key'] if r in targets else None) for r in ROLES}}
    return json.dumps(value, separators=(',', ':'))


def write_if_changed(path, text):
    try:
        with open(path, encoding='utf-8') as f:
            if f.read() == text:
                return False
    except OSError:
        pass
    tmp = f'{path}.{os.getpid()}.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        f.write(text)
    os.replace(tmp, path)  # readers never see half a file
    return True


def touch(path):
    try:
        with open(path, 'w', encoding='utf-8'):
            pass
    except OSError as e:
        print(f'Could not write {path}: {e}', file=sys.stderr)


def alive(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    try:  # a zombie is gone too
        with open(f'/proc/{pid}/stat', encoding='utf-8') as f:
            return f.read().rsplit(')', 1)[1].split()[0] != 'Z'
    except (OSError, IndexError):
        return True


def page_rect(w, h, iw, ih):
    """Where the page image goes in a w×h window: scaled to fit the square at the bottom (w × min(w, h)), centred."""
    box_y, box = max(0, h - w), min(w, h)
    if iw <= 0 or ih <= 0 or w <= 0 or h <= 0:
        return 0, box_y, 0, 0
    scale = min(w / iw, box / ih)
    sw, sh = max(1, round(iw * scale)), max(1, round(ih * scale))
    return (w - sw) // 2, box_y + (box - sh) // 2, sw, sh


# ---- GTK ----

def run(out, app_pid, icon):
    if os.environ.get('WAYLAND_DISPLAY') and os.environ.get('DISPLAY') and 'GDK_BACKEND' not in os.environ:
        os.environ['GDK_BACKEND'] = os.environ.get('SC_HAULING_GDK_BACKEND', 'x11')  # see "Limits" above
    try:
        import gi
        gi.require_version('Gtk', '3.0')
        gi.require_version('Gdk', '3.0')
        gi.require_version('GdkPixbuf', '2.0')
        from gi.repository import Gtk, Gdk, GdkPixbuf, GLib
    except (ImportError, ValueError) as e:
        print(f'GTK 3 for Python is missing ({e}); install python3-gi and gir1.2-gtk-3.0.', file=sys.stderr)
        return 3
    ok, _ = Gtk.init_check(sys.argv[:1])
    if not ok or Gdk.Display.get_default() is None:
        print('No display: the MFD screens need a graphical session (DISPLAY or WAYLAND_DISPLAY).', file=sys.stderr)
        return 2
    display = Gdk.Display.get_default()
    wayland = 'wayland' in type(display).__name__.lower()

    settings_file = os.path.join(out, 'settings.json')
    screens_file = os.path.join(out, 'screens.json')
    layout_file = os.path.join(out, 'auto-screens.json')
    open_flag, exit_flag = os.path.join(out, 'open.flag'), os.path.join(out, 'exit.flag')

    css = Gtk.CssProvider()
    css.load_from_data(b'.mfd-page { background-color: #000; }')
    Gtk.StyleContext.add_provider_for_screen(Gdk.Screen.get_default(), css, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)

    def all_screens():
        screens = []
        for i in range(display.get_n_monitors()):
            m = display.get_monitor(i)
            g = m.get_geometry()
            name = ' '.join(p for p in (m.get_manufacturer(), m.get_model()) if p) or f'Screen {i + 1}'
            screens.append(make_screen(i, name, g.x, g.y, g.width, g.height, m.is_primary()))
        return screens

    class Page:
        def __init__(self, role, screen):
            self.role, self.key, self.stamp, self.pixbuf, self.size = role, screen['key'], None, None, (0, 0)
            w = self.win = Gtk.Window(title=f"{ROLES[role]['name']} hauling")
            w.get_style_context().add_class('mfd-page')
            w.set_decorated(False)
            w.set_keep_above(True)
            w.set_skip_taskbar_hint(True)
            w.set_skip_pager_hint(True)
            w.set_accept_focus(False)
            w.set_focus_on_map(False)
            w.set_can_focus(False)
            w.set_type_hint(Gdk.WindowTypeHint.UTILITY)
            w.set_icon_name('image-x-generic')
            w.connect('delete-event', lambda *_: True)  # only Exit (or the program ending) closes them
            self.image = Gtk.Image()
            self.image.set_valign(Gtk.Align.START)
            self.image.set_halign(Gtk.Align.START)
            fixed = Gtk.Fixed()  # the image does not size the window
            fixed.put(self.image, 0, 0)
            self.fixed = fixed
            w.add(fixed)
            w.connect('size-allocate', lambda _w, a: self.resized(a.width, a.height))
            w.set_default_size(screen['width'], screen['height'])
            if wayland:
                w.fullscreen_on_monitor(Gdk.Screen.get_default(), screen['index'])
            else:
                w.move(screen['x'], screen['y'])
                w.resize(screen['width'], screen['height'])
            w.show_all()
            if not wayland:
                w.move(screen['x'], screen['y'])

        def resized(self, w, h):
            if (w, h) != self.size:
                self.size = (w, h)
                self.draw()

        def draw(self):
            w, h = self.size
            if not self.pixbuf or w <= 0 or h <= 0:
                self.image.clear()
                return
            x, y, sw, sh = page_rect(w, h, self.pixbuf.get_width(), self.pixbuf.get_height())
            self.image.set_from_pixbuf(self.pixbuf.scale_simple(sw, sh, GdkPixbuf.InterpType.BILINEAR))
            self.fixed.move(self.image, x, y)

        def load(self, png):
            try:
                st = os.stat(png)
            except OSError:
                return
            stamp = (st.st_mtime_ns, st.st_size, st.st_ino)
            if stamp == self.stamp:
                return
            try:
                self.pixbuf = GdkPixbuf.Pixbuf.new_from_file(png)
            except GLib.Error:
                return  # being replaced; next tick
            self.stamp = stamp
            self.draw()

        def close(self):
            self.win.destroy()

    pages = {}

    def update_screens():
        screens = all_screens()
        targets, save = pick_targets(screens, read_choices(settings_file), read_json(layout_file))
        if save:
            write_if_changed(layout_file, json.dumps(save, separators=(',', ':')))
        for r in ROLES:
            p, s = pages.get(r), targets.get(r)
            if p and (not s or p.key != s['key']):
                p.close()
                del pages[r]
            if s and r not in pages:
                pages[r] = Page(r, s)
        write_if_changed(screens_file, screens_json(screens, targets))

    state = {'quitting': False, 'tick': 0}

    def quit_screens(*_):
        if state['quitting']:
            return False
        state['quitting'] = True
        for p in list(pages.values()):
            p.close()
        pages.clear()
        Gtk.main_quit()
        return False

    # ---- tray ----
    indicator = None
    for name in ('AyatanaAppIndicator3', 'AppIndicator3'):
        try:
            gi.require_version(name, '0.1')
            AppIndicator = __import__('gi.repository.' + name, fromlist=[name])
            break
        except (ImportError, ValueError):
            AppIndicator = None
    if AppIndicator:
        menu = Gtk.Menu()
        open_item = Gtk.MenuItem(label='Open planner window')
        open_item.connect('activate', lambda *_: touch(open_flag))
        exit_item = Gtk.MenuItem(label='Exit')
        exit_item.connect('activate', lambda *_: (touch(exit_flag), quit_screens()))
        menu.append(open_item)
        menu.append(Gtk.SeparatorMenuItem())
        menu.append(exit_item)
        menu.show_all()
        indicator = AppIndicator.Indicator.new('sc-hauling-planner', 'applications-games',
                                               AppIndicator.IndicatorCategory.APPLICATION_STATUS)
        if icon and os.path.isfile(icon):
            indicator.set_icon_full(os.path.abspath(icon), 'SC Hauling Planner')
        indicator.set_title('SC Hauling Planner (MFDs)')
        indicator.set_menu(menu)
        indicator.set_secondary_activate_target(open_item)  # middle click opens the window
        indicator.set_status(AppIndicator.IndicatorStatus.ACTIVE)
    else:
        print('No tray icon: AyatanaAppIndicator3 / AppIndicator3 for Python is not installed '
              '(gir1.2-ayatanaappindicator3-0.1).', file=sys.stderr, flush=True)

    def tick():
        if state['quitting']:
            return False
        if not alive(app_pid):
            quit_screens()
            return False
        if state['tick'] % 5 == 0:  # screens and choices every 2 s
            try:
                update_screens()
            except Exception as e:  # keep showing the pages
                print(f'Screens: {e}', file=sys.stderr, flush=True)
        state['tick'] += 1
        for r, p in list(pages.items()):
            p.load(os.path.join(out, ROLES[r]['png']))
        return True

    for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, sig, quit_screens)
    tick()
    GLib.timeout_add(400, tick)
    Gtk.main()
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(description="Shows SC Hauling Planner's MFD pages on the MFD screens, with a tray icon.")
    ap.add_argument('--out', required=True, help='folder with hauling-l.png, hauling-r.png, settings.json and the flags')
    ap.add_argument('--app-pid', required=True, type=int, help='the planner; this ends when it does')
    ap.add_argument('--icon', help='tray icon image (PNG or SVG)')
    a = ap.parse_args(argv)
    if not os.path.isdir(a.out):
        os.makedirs(a.out, exist_ok=True)
    return run(a.out, a.app_pid, a.icon)


if __name__ == '__main__':
    sys.exit(main())
