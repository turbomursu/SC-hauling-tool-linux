# SC Hauling Planner {{version}} (Linux)

Plans your Star Citizen hauling contracts: the order of stops for all your accepted contracts, and how to load your
ship's cargo grid at each pickup. It reads the game's `Game.log` while you play and never changes game files.

Use it in one of two ways (both are in the menu after installing):

- **Desktop window:** route, cargo plan and contracts in one window on your monitor.
- **MFD screens:** the stops and cargo pages on two MFDs with screens (WinWing MFD1-L and MFD1-R), driven by the MFD
  buttons. A window is still there for setup and fixes.

## What you need

- **Node.js 20 or newer.** Check with `node --version`. If yours is older or missing: your distribution's `nodejs`
  package if it is new enough, [NodeSource](https://github.com/nodesource/distributions), or for your user only
  [nvm](https://github.com/nvm-sh/nvm) (`nvm install 22`).
- **A Chromium-based browser** (Chromium, Google Chrome, Brave or Edge) for the window and for drawing the MFD pages.
  Ubuntu's Chromium snap works but is the last choice; `SC_HAULING_BROWSER=/path/to/browser` picks one.

Optional:

| For | Debian / Ubuntu | Fedora | Arch |
|---|---|---|---|
| MFD screens | `python3-gi gir1.2-gtk-3.0` | `python3-gobject gtk3` | `python-gobject gtk3` |
| Tray icon (MFD mode) | `gir1.2-ayatanaappindicator3-0.1` | `libayatana-appindicator-gtk3` | `libayatana-appindicator` |
| mobiGlas scan: text recognition | `tesseract-ocr` | `tesseract tesseract-langpack-eng` | `tesseract tesseract-data-eng` |
| Window always on top | `wmctrl` | `wmctrl` | `wmctrl` |
| mobiGlas scan: screenshot | `grim` (Wayland: sway, Hyprland), `gnome-screenshot`, `kde-spectacle`; X11: `maim xdotool` | same | same |

**On top** (in the window's header) keeps the planner window above the game; run Star Citizen in borderless windowed
mode, since a fullscreen game covers it. It works on X11 and, on Wayland desktops, through XWayland: the window then
starts through XWayland, which takes effect the next time the planner starts. GNOME and KDE honour it.

On GNOME the tray icon also needs the *AppIndicator and KStatusNotifierItem Support* extension.

The installer checks all of these and lists what is missing; it installs nothing but the planner itself.

## Install

1. Download **sc-hauling-planner-linux-{{version}}.tar.gz** and unpack it:

   ```sh
   tar xzf sc-hauling-planner-linux-{{version}}.tar.gz
   cd sc-hauling-planner-linux-{{version}}
   sh install.sh
   ```

   No root is needed: it installs for your user only, into `~/.local`.
2. **Controller buttons** (the MFDs, or any joystick, throttle, button box or gamepad you bind in **Controls…**) need
   nothing extra: Linux lets the logged-in user read game controllers. If the planner says it has no permission to read
   one, add yourself to the `input` group and log in again:

   ```sh
   sudo usermod -aG input $USER
   ```

Start **SC Hauling Planner** or **SC Hauling Planner (MFD screens)** from your applications menu, or from a terminal:

```sh
sc-hauling-planner                 # desktop window
sc-hauling-planner --mode mfd      # MFD screens
```

The first start needs internet once, to download the Star Citizen place and ship lists (kept for a week).

## First use

1. **Game:** the planner looks for the game in the usual Wine / Lutris / Proton places (the `StarCitizen/LIVE`
   folder that holds `Game.log`). If the button at the top says *Game.log not found*, click it and choose your game
   folder.
2. **Ship:** type your ship's name and pick it from the list.
3. **Cargo access / off grid…:** tick which sides of each cargo grid have doors, and how many boxes fit outside
   the grids, if you overload.
4. Accept hauling contracts in the game. They appear in the planner on their own.

If a contract shows `? SCU`, open it in the mobiGlas, click **Scan mobiGlas in 5 s** and switch to the game before
the countdown ends. The scan takes a screenshot and reads it with Tesseract. Fix anything else on the **Contracts** tab.

## MFD screens

The MFDs' screens must be connected as displays of your desktop. The left MFD shows the stops and the right one the
cargo plan. The contracts page lists every contract with its lots, their stops and whether each is to pick up, on
board or done; Prev / Next scroll it. Click **MFDs…** in the window to:

- **Choose the screens.** *Auto* uses the portrait screens, left to right.
- **Assign buttons.** Click an action, then press the MFD button you want for it. Each MFD starts with:

  | Button | Action |
  |---|---|
  | Bottom 1 / Bottom 2 | previous / next stop |
  | Bottom 3 | switch between stops and cargo |
  | Bottom 4 | mark the stop done |
  | Bottom 5 | scan the mobiGlas |
  | Gain rocker | cargo layer up / down |
  | Left 1 | hide / show the planner |
  | Left 2 | contracts page (again: back) |

  A button that is also bound in the game acts in the game too, so pick ones you have not bound.
- **Line up the labels.** Use **Closer** / **Wider** until the labels sit next to the buttons.

The pages are borderless windows that stay on top and never take the keyboard focus. On X11 (and XWayland, used by
default when available) they are placed exactly on each screen. On native Wayland an application cannot place its
windows, so they are made full screen on the chosen monitor instead; GNOME and KDE honour this, other compositors may
not, and the windows may show up in the task switcher.

The planner keeps running in the tray when you close the window. Click its icon for **Open planner window**, or
**Exit** to stop the planner. Without a tray (no AppIndicator), start `sc-hauling-planner` again to get the window back.

## Update

Unpack the new release and run its `install.sh`. Your settings and fixes are kept.

## Uninstall

```sh
sh ~/.local/share/sc-hauling-planner/app/uninstall.sh            # keeps your settings and fixes
sh ~/.local/share/sc-hauling-planner/app/uninstall.sh --purge    # removes them too
```


## Where things are

- Program: `~/.local/share/sc-hauling-planner/app`
- Command: `~/.local/bin/sc-hauling-planner`; menu entries: `~/.local/share/applications/sc-hauling-planner*.desktop`
- Your settings, fixes and the downloaded lists: `~/.local/share/sc-hauling-planner`
- Log, if something goes wrong: `~/.local/share/sc-hauling-planner/hauling/desktop/app.log`
