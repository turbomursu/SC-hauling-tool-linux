# SC Hauling Planner (Linux)

> Linux version of [SC Hauling Planner](https://github.com/turbomursu/SC-hauling-tool). Forked from Windows release 1.1.3;
> the Windows-only parts (PowerShell OCR/HID/screen helpers, the C# installer and launcher) still need Linux replacements.

Plans your Star Citizen hauling contracts while you play. It reads the contracts you accept from the game's `Game.log`
and works out:

- **the route:** the order of pickups and drop-offs for all your contracts together, shortest first;
- **the cargo plan:** which boxes to request at each pickup and where they go in your ship's cargo grid, so cargo for
  later stops ends up deepest.

Use it in a **desktop window**, or on **two MFD screens** (WinWing MFD1-L and MFD1-R) driven by the MFD buttons. The
installer asks which.

![The planner window: route on the left, cargo plan on the right](docs/window.png)

<p>
  <img src="docs/mfd-stops.png" width="384" alt="Left MFD: the stops">
  <img src="docs/mfd-cargo.png" width="384" alt="Right MFD: the cargo plan">
</p>

It never changes game files and needs no account. Place, ship and cargo data come from the
[Star Citizen Wiki API](https://api.star-citizen.wiki) and are kept for a week.

## Install

Download **SC-Hauling-Planner-Setup-*version*.exe** from [Releases](../../releases) and run it.
Full instructions: [release/INSTALL.md](release/INSTALL.md) (also in the program folder as `README.txt`).

Windows 10 or 11 with Microsoft Edge. The installer brings its own Node.js; no administrator rights are needed.

## What it does

- **Contracts from Game.log:** accepted, delivered, completed, failed and abandoned contracts, including contracts with
  several pickups. Contracts accepted before the current game session are recovered from the game's `logbackups`.
- **mobiGlas scan:** `Game.log` often lacks a contract's cargo and SCU. **Scan mobiGlas** reads the contract open in
  the mobiGlas with Windows' built-in text recognition (English).
- **Fixes:** edit cargo, SCU and places, mark lots or stops done, hide contracts, or add contracts by hand.
- **Route:** every order is tried for up to about 9 stops; beyond that, a fast search that keeps improving the
  order. A contract's pickups always come before its drop-off, and each stop unloads before it loads. Distances are
  straight lines between places; a jump between systems counts as one leg.
- **Cargo:** your ship's grids from the wiki, the open sides of each grid (you set these), and space outside the grids
  for overloading.
- **MFD mode:** the left MFD shows the stops and the right one the cargo plan; a contracts page lists every contract
  and its lots. The MFD buttons move between stops and layers, switch pages, mark a stop done or start a scan. The program stays in the tray.

## Run from source

Needs [Node.js](https://nodejs.org) 22 or newer on Windows.

```powershell
npm install          # only for the tests and the type check
npm start            # desktop window
npm run start:mfd    # MFD screens
```

Data goes to `data\` in the repository folder (`--home <folder>` puts it elsewhere).

```powershell
npm test             # Playwright tests, in Microsoft Edge
npm run typecheck    # TypeScript check of the JavaScript (nothing is compiled)
npm run build        # the installer and portable zip, into dist\
```

`npm run build` bundles the Node.js that runs it, and compiles the launcher and installer (`release\launcher.cs`,
`release\setup.cs`) with the C# compiler that comes with Windows. Before packing, it starts the packaged planner once in
each mode. The version is `package.json`'s.

## Files

| | |
|---|---|
| `src/app.mjs`, `app.html` | the program: a local web server (127.0.0.1 only) and its Edge app window |
| `src/hauling.mjs` | keeps the plan current; MFD pages and buttons |
| `src/missions.mjs` | contracts from `Game.log` |
| `src/wiki.mjs` | places, ships, cargo and box sizes from the wiki API |
| `src/plan.mjs`, `route.mjs`, `packing.mjs` | the plan: lots, route, cargo loading |
| `src/page.mjs`, `bezel.mjs` | the route and cargo pages |
| `src/scan.mjs`, `ocr.ps1` | the mobiGlas scan |
| `src/fixes.mjs` | fixes and ship settings |
| `src/buttons.mjs`, `hid-reader.ps1`, `HidReader.cs` | MFD buttons (read-only) |
| `src/render.mjs`, `mfd-screens.ps1` | MFD pages as images, shown on the MFD screens |
| `src/mfds.json` | the MFDs' USB IDs, button positions and default buttons |
| `src/game-paths.mjs` | finding the game folder |
| `release/` | installer, launcher, build script, install instructions |

## License

GNU General Public License, version 2 only (GPL-2.0-only); see [LICENSE](LICENSE). Releases bundle Node.js, which has its
own license (`THIRD-PARTY-NOTICES.txt` in the program folder).

Star Citizen is a trademark of Cloud Imperium Rights LLC. This project is not made or endorsed by Cloud Imperium.
