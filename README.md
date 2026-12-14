# SC Hauling Planner (Linux)

> Linux version of [SC Hauling Planner](https://github.com/turbomursu/SC-hauling-tool). Forked from Windows release 1.1.3;
> the Windows-only parts (PowerShell OCR/HID/screen helpers, the C# installer and launcher) are replaced with Linux ones:
> Tesseract for the scan, evdev (`/dev/input`) for controller buttons, GTK for the MFD screens and a tarball with `install.sh`.

Plans your Star Citizen hauling contracts while you play. It reads the contracts you accept from the game's `Game.log`
and works out:

- **the route:** the order of pickups and drop-offs for all your contracts together, shortest first;
- **the cargo plan:** which boxes to request at each pickup and where they go in your ship's cargo grid, so cargo for
  later stops ends up deepest.

Use it in a **desktop window**, or on **two MFD screens** (WinWing MFD1-L and MFD1-R) driven by the MFD buttons. The
installer adds a menu entry for each.

![The planner window: route on the left, cargo plan on the right](docs/window.png)

<p>
  <img src="docs/mfd-stops.png" width="384" alt="Left MFD: the stops">
  <img src="docs/mfd-cargo.png" width="384" alt="Right MFD: the cargo plan">
</p>

It never changes game files and needs no account. Place, ship and cargo data come from the
[Star Citizen Wiki API](https://api.star-citizen.wiki) and are kept for a week.

## Install

Download **sc-hauling-planner-linux-*version*.tar.gz** from [Releases](../../releases), unpack it and run
`sh install.sh`. Full instructions: [release/INSTALL.md](release/INSTALL.md) (also in the release folder as `README.md`).

Needs Node.js 20 or newer and a Chromium-based browser (Chromium, Google Chrome, Brave or Edge). No root is needed; it
installs into `~/.local`. Optional: python3-gi with GTK 3 and AppIndicator for the MFD screens and tray, Tesseract and a
screenshot tool (grim, gnome-screenshot, spectacle or maim) for the scan, wmctrl for keeping the window on top. Controller buttons need nothing extra: the
logged-in user can read joysticks.

## What it does

- **Your own buttons:** in **Controls…**, bind any button of a joystick, throttle, button box, gamepad or the MFDs to
  next/previous stop, layer up/down, mark stop done, scan, contracts and more, in the window and on the MFDs. The game
  still gets every press.
- **On top:** keeps the planner window above other windows, the game too (borderless windowed mode). Uses wmctrl;
  on Wayland the window runs through XWayland for it.

- **Contracts from Game.log:** accepted, delivered, completed, failed and abandoned contracts, including contracts with
  several pickups. Contracts accepted before the current game session are recovered from the game's `logbackups`.
- **mobiGlas scan:** `Game.log` often lacks a contract's cargo and SCU. **Scan mobiGlas** reads the contract open in
  the mobiGlas from a screenshot with Tesseract OCR (English).
- **Fixes:** edit cargo, SCU and places, mark lots or stops done, hide contracts, or add contracts by hand.
- **Route:** every order is tried for up to about 9 stops; beyond that, a fast search that keeps improving the
  order. A contract's pickups always come before its drop-off, and each stop unloads before it loads. Distances are
  straight lines between places; a jump between systems counts as one leg.
- **Cargo:** your ship's grids from the wiki, the open sides of each grid (you set these), and space outside the grids
  for overloading.
- **MFD mode:** the left MFD shows the stops and the right one the cargo plan; a contracts page lists every contract
  and its lots. The MFD buttons move between stops and layers, switch pages, mark a stop done or start a scan. The program stays in the tray.

## Run from source

Needs [Node.js](https://nodejs.org) 20 or newer on Linux, and a Chromium-based browser.

```sh
npm install          # only for the tests and the type check
npm start            # desktop window
npm run start:mfd    # MFD screens
```

Data goes to `data/` in the repository folder (`--home <folder>` puts it elsewhere).

```sh
npx playwright install chromium                # once: Playwright's Chromium for the tests
SC_TEST_BROWSER=chromium npm test              # Playwright tests, in Chromium
npm run typecheck    # TypeScript check of the JavaScript (nothing is compiled)
npm run build        # the release tarball, into dist/
```

`npm run build` packs `src/`, `install.sh` and `uninstall.sh` (`release/linux/`) into
`dist/sc-hauling-planner-linux-<version>.tar.gz`. Node.js is not bundled. Before packing, it starts the packaged planner
once in each mode. The version is `package.json`'s.

## Files

| | |
|---|---|
| `src/app.mjs`, `app.html` | the program: a local web server (127.0.0.1 only) and its Chromium app window |
| `src/hauling.mjs` | keeps the plan current; MFD pages and buttons |
| `src/missions.mjs` | contracts from `Game.log` |
| `src/wiki.mjs` | places, ships, cargo and box sizes from the wiki API |
| `src/plan.mjs`, `route.mjs`, `packing.mjs` | the plan: lots, route, cargo loading |
| `src/page.mjs`, `bezel.mjs` | the route and cargo pages |
| `src/scan.mjs`, `ocr.mjs` | the mobiGlas scan |
| `src/fixes.mjs` | fixes and ship settings |
| `src/buttons.mjs`, `input-linux.mjs` | buttons of any game controller, the MFDs too (read-only, through evdev) |
| `src/render.mjs`, `mfd-screens.py` | MFD pages as images, shown on the MFD screens (GTK) and the tray icon |
| `src/mfds.json` | the MFDs' USB IDs, button positions and default buttons |
| `src/game-paths.mjs` | finding the game folder |
| `src/on-top.mjs` | keeping the window on top (wmctrl or xdotool) |
| `release/` | build script, install instructions; `release/linux/`: `install.sh`, `uninstall.sh` |

## License

GNU General Public License, version 2 only (GPL-2.0-only); see [LICENSE](LICENSE). Releases run on your own Node.js
(`THIRD-PARTY-NOTICES.txt` in the release folder).

Star Citizen is a trademark of Cloud Imperium Rights LLC. This project is not made or endorsed by Cloud Imperium.
