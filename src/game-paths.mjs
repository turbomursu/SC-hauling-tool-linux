// Game folders: which Star Citizen installs (LIVE, PTU, HOTFIX, a preview channel, another drive...) the app reads from.
// Stored in <home>/game-settings.json; nothing here writes game files.
//
// { version: 1, active: 'live', installs: [{ id, name, root, profile }] }
//   root     the channel folder that holds Game.log and user/client/0 (e.g. .../StarCitizen/LIVE)
//   profile  the SC profile folder under user/client/0/Profiles (normally "default")
// On Linux the game runs under Wine/Proton, so the launcher's library is inside a Wine prefix (drive_c/...).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const WIN = process.platform === 'win32';
const RSI = ['Program Files', 'Roberts Space Industries', 'StarCitizen'];
const LUG = path.join(os.homedir(), 'Games', 'star-citizen', 'drive_c', ...RSI); // LUG-Helper / Lutris default prefix
const subdirs = dir => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => path.join(dir, e.name)); } catch { return []; } };
const isDir = dir => { try { return fs.statSync(dir).isDirectory(); } catch { return false; } };

/** Launcher library folders that exist: SC_HAULING_LIBRARY alone when set, else the usual Wine/Proton prefixes. */
export function libraries() {
  if (process.env.SC_HAULING_LIBRARY) return [process.env.SC_HAULING_LIBRARY];
  if (WIN) return [String.raw`C:\Program Files\Roberts Space Industries\StarCitizen`];
  const home = os.homedir();
  const steams = [path.join(home, '.local', 'share', 'Steam'), path.join(home, '.steam', 'steam'),
    path.join(home, '.var', 'app', 'com.valvesoftware.Steam', '.local', 'share', 'Steam')];
  const prefixes = [
    path.join(home, 'Games', 'star-citizen'),
    ...subdirs(path.join(home, 'Games')),
    path.join(home, '.wine'),
    ...steams.flatMap(steam => subdirs(path.join(steam, 'steamapps', 'compatdata')).map(dir => path.join(dir, 'pfx'))),
  ];
  const found = [];
  for (const lib of prefixes.map(prefix => path.join(prefix, 'drive_c', ...RSI))) {
    if (isDir(lib) && !found.includes(lib)) found.push(lib);
  }
  return found;
}

// Where the RSI launcher installs channels: the first library found (the LUG-Helper default when none is).
// SC_HAULING_LIBRARY points detection elsewhere (e.g. another prefix or tests).
export const DEFAULT_LIBRARY = process.env.SC_HAULING_LIBRARY || libraries()[0] || (WIN ? String.raw`C:\Program Files\Roberts Space Industries\StarCitizen` : LUG);
/** A full game folder path for messages, such as ~/Games/star-citizen/drive_c/.../StarCitizen/LIVE (home spelled out). */
export const EXAMPLE_ROOT = WIN ? String.raw`C:\Program Files\Roberts Space Industries\StarCitizen\LIVE` : path.join(LUG, 'LIVE');
const CHANNEL_ORDER = ['LIVE', 'PTU', 'EPTU', 'HOTFIX', 'TECH-PREVIEW'];
const idPattern = /^[a-z0-9][a-z0-9-]{0,39}$/;
const profilePattern = /^[A-Za-z0-9_][A-Za-z0-9_ .-]{0,59}$/;
const badPathCharacters = /[\u0000-\u001f"<>|?*]/;

export const settingsFile = dataDir => path.join(dataDir, 'game-settings.json');
export const slug = name => String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'game';
const rank = name => { const index = CHANNEL_ORDER.indexOf(name.toUpperCase()); return index < 0 ? CHANNEL_ORDER.length : index; };
export const samePath = (a, b) => {
  const norm = p => path.resolve(p).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b);
};

/** Files the app reads for one install. `mappings` overrides the exported-layouts folder (a test folder). */
export function gamePaths(install, { mappings = '' } = {}) {
  const client = path.join(install.root, 'user', 'client', '0');
  return {
    root: install.root,
    profilesDir: path.join(client, 'Profiles'),
    actionmaps: path.join(client, 'Profiles', install.profile, 'actionmaps.xml'),
    mappingsDir: mappings || path.join(client, 'controls', 'mappings'),
    gameLog: path.join(install.root, 'Game.log'),
    buildManifest: path.join(install.root, 'build_manifest.id')
  };
}

export function looksLikeGame(dir) {
  return ['Game.log', 'build_manifest.id', path.join('user', 'client', '0'), path.join('Bin64', 'StarCitizen.exe')]
    .some(entry => fs.existsSync(path.join(dir, entry)));
}

/** Channel folders under a launcher library folder, LIVE first. */
function detectIn(library) {
  let names;
  try { names = fs.readdirSync(library, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name); }
  catch { return []; }
  return names.filter(name => looksLikeGame(path.join(library, name)))
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
    .map(name => ({ id: slug(name), name, root: path.join(library, name), profile: 'default' }));
}

/** Channel folders in one library folder, or (by default) in every library found; LIVE first, ids and names kept unique. */
export function detectInstalls(library = null) {
  const found = library ? detectIn(library) : libraries().flatMap(detectIn);
  const out = [];
  for (const item of found.sort((a, b) => rank(a.name) - rank(b.name))) {
    let { id, name } = item;
    for (let n = 2; out.some(o => o.id === id || o.name.toLowerCase() === name.toLowerCase()); n++) { id = `${item.id.slice(0, 36)}-${n}`; name = `${item.name} (${n})`; }
    out.push({ ...item, id, name });
  }
  return out;
}

/** Used until the user saves game folders: the detected channels, or the standard LIVE folder. */
export function defaultSettings(library = null) {
  const found = detectInstalls(library);
  const installs = found.length ? found : [{ id: 'live', name: 'LIVE', root: path.join(library || DEFAULT_LIBRARY, 'LIVE'), profile: 'default' }];
  return { version: 1, active: installs[0].id, installs };
}

export function validGameSettings(value) {
  const fail = message => { throw Object.assign(new Error(`Invalid game folders: ${message}`), { status: 400 }); };
  if (value?.version !== 1 || !Array.isArray(value.installs) || typeof value.active !== 'string') fail('expected { version: 1, active, installs }.');
  if (!value.installs.length || value.installs.length > 20) fail('keep between 1 and 20 game folders.');
  const installs = value.installs.map((item, index) => {
    const where = `game folder ${index + 1}`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) fail(`${where} is not an object.`);
    const { id, name, root, profile } = item;
    if (typeof id !== 'string' || !idPattern.test(id)) fail(`${where} has an invalid id.`);
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 60 || /[\u0000-\u001f]/.test(name)) fail(`${where} needs a name of up to 60 characters.`);
    if (typeof root !== 'string' || !root.trim() || root.length > 400 || badPathCharacters.test(root) || !path.isAbsolute(root.trim())) {
      fail(`"${name}": the folder must be a full path, such as ${EXAMPLE_ROOT}.`);
    }
    if (typeof profile !== 'string' || !profilePattern.test(profile) || profile.includes('..')) fail(`"${name}": invalid SC profile name.`);
    return { id, name: name.trim(), root: path.normalize(root.trim()), profile };
  });
  if (new Set(installs.map(item => item.id)).size !== installs.length) fail('two game folders share an id.');
  if (new Set(installs.map(item => item.name.toLowerCase())).size !== installs.length) fail('give every game folder a different name.');
  if (!installs.some(item => item.id === value.active)) fail('the active game folder is not in the list.');
  return { version: 1, active: value.active, installs };
}

/** Saved settings, or the detected defaults when none are saved yet ({ saved: false }). Invalid saved files throw. */
export function loadGameSettings(dataDir) {
  let text;
  try { text = fs.readFileSync(settingsFile(dataDir), 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return { settings: defaultSettings(), saved: false }; throw error; }
  try { return { settings: validGameSettings(JSON.parse(text)), saved: true }; }
  catch (error) { throw new Error(`Cannot load ${settingsFile(dataDir)} (${error.message}); fix or remove it.`, { cause: error }); }
}

export const activeInstall = settings => settings.installs.find(item => item.id === settings.active) || settings.installs[0];

/** SC profile folders of an install (folders under user/client/0/Profiles). */
export function listProfiles(install) {
  try {
    return fs.readdirSync(gamePaths(install).profilesDir, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && profilePattern.test(entry.name)).map(entry => entry.name).sort();
  } catch { return []; }
}

export function readBuild(install) {
  try { return JSON.parse(fs.readFileSync(gamePaths(install).buildManifest, 'utf8')).Data?.Branch || null; } catch { return null; }
}

/** What the Game folders page shows about one install: which files exist, profiles and build. */
export function describeInstall(install) {
  const paths = gamePaths(install);
  const info = file => { try { const stat = fs.statSync(file); return { exists: true, modified: stat.mtime.toISOString() }; } catch { return { exists: false }; } };
  let layouts = 0;
  try { layouts = fs.readdirSync(paths.mappingsDir).filter(name => /\.xml$/i.test(name)).length; } catch { /* no exports yet */ }
  return {
    ...install, paths, profiles: listProfiles(install), build: readBuild(install), layouts,
    found: { root: fs.existsSync(install.root), actionmaps: info(paths.actionmaps), gameLog: info(paths.gameLog), mappings: fs.existsSync(paths.mappingsDir) }
  };
}
