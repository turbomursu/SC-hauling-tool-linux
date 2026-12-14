// The planner core: keeps the plan current from Game.log, and in MFD mode renders hauling-l.png and hauling-r.png and
// acts on the MFD buttons. Used by app.mjs (the program), in window or MFD mode.
// Files (all in the data folder; nothing is written to the game folder):
//   overrides.json      manual fixes and ship choice (written by the window)
//   ship-settings.json  per ship, kept for good: { [slug]: { access: ["front,rear", …], offGrid: { "32": 2 } } }
//   scans.json          mobiGlas scans, by mission id
//   plan.json           the current plan
//   contracts.json      contract texts recovered from logbackups
//   <out>/view.json     what each MFD shows: { "mfd-l": { page: chart|stops|cargo, stop, layer }, ... } (chart: hidden)
//   <out>/settings.json haulingButtons: { "mfd-l": { next: "button1", ... } }, osbSpacing, screens (written by the window)
//   <out>/assign.json   { dev, action } from the window → the next press of that MFD adds { button }
//   <out>/scan.flag     read the screen once
import fs from 'node:fs';
import path from 'node:path';
import { parseMissions, recoverFromBackups, activeHauls } from './missions.mjs';
import { loadWiki, makeResolver } from './wiki.mjs';
import { buildHaulPlan } from './plan.mjs';
import { fileURLToPath } from 'node:url';
import { buildHaulingPage, buildBlankPage, contractList, ACTIONS, CHART_ACTIONS } from './page.mjs';
import { parseScan, attachScan } from './scan.mjs';
import { ocrScreen } from './ocr.mjs';
import { startButtons } from './buttons.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const MFDS = JSON.parse(fs.readFileSync(path.join(HERE, 'mfds.json'), 'utf8'));
/** @type {Record<string, { file: string, title: string }>} */
export const DEVS = Object.fromEntries(Object.entries(MFDS.devices).map(([d, v]) => [d, { file: v.file, title: v.title }]));
// Bezel spots of the MFD buttons, as page markers: [{ token, spot }].
export const MARKERS = Object.entries(MFDS.spots).map(([token, spot]) => ({ token, spot }));
const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
const writeJson = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file + '.tmp', JSON.stringify(value, null, 1)); fs.renameSync(file + '.tmp', file); };
// Show / hide hauling: the pressed MFD decides. Hauling on shows each MFD's own last page (stops or cargo); off blanks them.
export function toggleViews(views, dev) {
  const show = (views[dev]?.page || 'chart') === 'chart';
  return Object.fromEntries(Object.entries(views).map(([d, v]) => {
    const on = (v.page || 'chart') !== 'chart';
    if (show) return [d, on ? v : { ...v, page: v.last || 'stops' }];
    return [d, on ? { ...v, page: 'chart', last: v.page } : v];
  }));
}
const stamp = p => { try { const s = fs.statSync(p); return `${s.mtimeMs}:${s.size}`; } catch { return 'missing'; } };

// devs: the MFD pages to render (both MFDs in MFD mode; {} in window mode, which draws its own pages).
// views: each MFD's first page. buttons: read the MFD buttons.
export function createHauling({ out, data, render, log = (_text) => {}, buttons = true, devs = DEVS, views = { 'mfd-l': { page: 'stops' }, 'mfd-r': { page: 'cargo' } } }) {
  const DATA = data;
  const F = {
    overrides: path.join(DATA, 'overrides.json'), ships: path.join(DATA, 'ship-settings.json'), scans: path.join(DATA, 'scans.json'), plan: path.join(DATA, 'plan.json'),
    contracts: path.join(DATA, 'contracts.json'), view: path.join(out, 'view.json'), scanFlag: path.join(out, 'scan.flag'), settings: path.join(out, 'settings.json'), assign: path.join(out, 'assign.json'),
  };
  let wiki = null, resolveAll = null, wikiLoading = null;
  let plan = null, planSig = null, missions = {}, ctx = null;
  let view = readJson(F.view, {});
  const lastHtml = {}, rendering = {}, again = {};
  let message = '', messageAt = 0, connected = [], buttonError = '', scanning = false;

  const ensureWiki = () => wikiLoading ||= loadWiki(DATA).then(w => {
    wiki = w; resolveAll = w.places.length ? makeResolver(w.places) : null;
    if (w.errors.length) log('Star Citizen wiki: ' + w.errors.join('; '));
  });
  const viewOf = dev => ({ page: 'stops', stop: 0, layer: 0, last: 'stops', ...(views[dev] || {}), ...(view[dev] || {}) });
  const setView = (dev, v) => { view = { ...view, [dev]: { ...viewOf(dev), ...v } }; writeJson(F.view, view); };
  // Ship settings live in ship-settings.json; older overrides.json files kept them under access / offGrid (still read).
  const withShips = o => {
    const ships = readJson(F.ships, {}), access = { ...o.access }, offGrid = { ...o.offGrid };
    for (const [slug, s] of Object.entries(ships)) { if (s?.access) access[slug] = s.access; if (s && 'offGrid' in s) offGrid[slug] = s.offGrid; }
    return { ...o, access, offGrid };
  };
  const buttonsOf = dev => readJson(F.settings, {}).haulingButtons?.[dev] || {};
  const say = text => { message = text; messageAt = Date.now(); log(text); };

  function rebuild(logText, gameLog) {
    missions = parseMissions(logText);
    if (activeHauls(missions).length) recoverFromBackups(missions, path.dirname(gameLog), F.contracts);
    plan = buildHaulPlan({ missions, wiki, resolveAll, overrides: withShips(readJson(F.overrides, {})), scans: readJson(F.scans, {}),
      previous: plan || readJson(F.plan, null) });
    plan.errors = wiki.errors;
    writeJson(F.plan, plan);
  }

  // Renders one MFD's hauling page if its HTML changed. Renders run one at a time per MFD; the latest view wins.
  async function renderDev(dev, force = false) {
    if (!plan || !ctx) return false;
    if (rendering[dev]) { again[dev] = true; return false; }
    const v = viewOf(dev), assigned = buttonsOf(dev), hidden = v.page === 'chart';
    const labels = {};
    for (const [action, token] of Object.entries(assigned)) {
      if (!token) continue;
      if (hidden) { if (CHART_ACTIONS[action]) labels[token] = CHART_ACTIONS[action]; }
      else if (action === 'page') labels[token] = (v.page === 'contracts' ? v.back : v.page) === 'cargo' ? 'STOPS' : 'CARGO';
      else if (action === 'contracts') labels[token] = v.page === 'contracts' ? 'ROUTE' : 'CONTRACTS';
      else if (ACTIONS[action] && !(v.page === 'contracts' && ['done', 'layerUp', 'layerDown'].includes(action))) labels[token] = ACTIONS[action];
    }
    const note = Date.now() - messageAt < 20000 ? message : '';
    const page = { labels, markers: ctx.markers[dev], spacing: ctx.spacing, size: ctx.size, title: devs[dev].title, note };
    const html = hidden ? buildBlankPage(page) : buildHaulingPage({ ...page, plan, view: v });
    const png = path.join(out, devs[dev].file + '.png');
    if (!force && html === lastHtml[dev] && fs.existsSync(png)) return false;
    rendering[dev] = true;
    try { await render(html, png); lastHtml[dev] = html; }
    finally { rendering[dev] = false; }
    if (again[dev]) { again[dev] = false; await renderDev(dev); }
    return true;
  }

  async function scan(dev) {
    if (scanning) return;
    scanning = true; say('Scanning the mobiGlas…');
    for (const d of dev ? [dev] : Object.keys(devs)) renderDev(d).catch(() => {});
    try {
      const lines = await ocrScreen({ timeout: 60000 }); // Tesseract; errors name the packages to install
      const result = parseScan(lines, wiki);
      if (!result.deliveries.length) { say('Scan: no "Deliver … SCU" objective on screen. Open the contract in mobiGlas and try again.'); return; }
      const candidates = activeHauls(missions).map(m => ({
        id: m.id, title: m.title,
        drops: Object.values(plan.jobs).filter(j => j.mission === m.id).map(j => j.to),
        count: Object.values(m.objectives).filter(o => o.kind === 'dropoff').length,
      }));
      const hit = attachScan(result, candidates);
      if (!hit) { say(`Scan: "${result.title || result.deliveries[0].to}" matches no accepted contract. Accept it first.`); return; }
      const scans = readJson(F.scans, {});
      scans[hit.id] = { ...result, at: new Date().toISOString() };
      writeJson(F.scans, scans);
      say(`Scanned: ${result.title || 'contract'} (${result.deliveries.map(d => `${d.total} ${d.cargo || ''}`).join(', ')})`);
      planSig = null; // rebuilt on the next update
    } catch (e) { say('Scan failed: ' + e.message); }
    finally { scanning = false; }
  }

  function press(dev, token) {
    const pending = readJson(F.assign, null);
    if (pending && pending.dev === dev && !pending.button) { writeJson(F.assign, { ...pending, button: token, at: new Date().toISOString() }); return; }
    const assigned = buttonsOf(dev);
    const action = Object.keys(assigned).find(a => assigned[a] === token);
    if (!action) return;
    const v = viewOf(dev), stops = plan?.stops.length || 0;
    const maxLayer = Math.max(1, ...(plan?.ship?.grids || []).map(g => g.h)) - 1;
    if (action === 'toggle') { // both MFDs switch together, following the one pressed
      const next = toggleViews(Object.fromEntries(Object.keys(devs).map(d => [d, viewOf(d)])), dev);
      for (const d of Object.keys(devs)) setView(d, next[d]);
      for (const d of Object.keys(devs)) if (d !== dev) renderDev(d).catch(e => log(e.message));
    }
    else if (action === 'scan') { scan(dev).then(() => update(null)).catch(() => {}); return; }
    else if (v.page === 'chart') return; // navigation works only while the hauling page is shown
    else if (action === 'contracts') setView(dev, v.page === 'contracts' ? { page: v.back === 'cargo' ? 'cargo' : 'stops' } : { page: 'contracts', back: v.page, row: 0 });
    else if (v.page === 'contracts') { // Prev / Next scroll the contracts; Stops/Cargo goes back; the rest does nothing here
      const n = plan ? contractList(plan).length : 0;
      if (action === 'next') setView(dev, { row: Math.min(Math.max(0, n - 1), (v.row || 0) + 1) });
      else if (action === 'prev') setView(dev, { row: Math.max(0, (v.row || 0) - 1) });
      else if (action === 'page') setView(dev, { page: v.back === 'cargo' ? 'cargo' : 'stops' });
      else return;
    }
    else if (action === 'next') setView(dev, { stop: Math.min(stops - 1, v.stop + 1), layer: 0 });
    else if (action === 'prev') setView(dev, { stop: Math.max(0, v.stop - 1), layer: 0 });
    else if (action === 'page') setView(dev, { page: v.page === 'cargo' ? 'stops' : 'cargo', layer: 0 });
    else if (action === 'layerUp') setView(dev, { layer: Math.min(maxLayer, v.layer + 1) });
    else if (action === 'layerDown') setView(dev, { layer: Math.max(0, v.layer - 1) });
    else if (action === 'done' && plan?.stops[v.stop]) {
      const s = plan.stops[v.stop], o = readJson(F.overrides, {});
      const ids = [...s.unload, ...s.load.map(j => plan.jobs[j]?.pickup).filter(Boolean)];
      o.done = [...new Set([...(o.done || []), ...ids])];
      writeJson(F.overrides, o);
      say(`Stop ${v.stop + 1} marked done: ${s.place.name}`);
      planSig = null;
      update(null).catch(() => {});
    }
    renderDev(dev).catch(e => log(e.message));
  }

  // Called by the program's loop; args null = re-plan with the last context (after a scan or button).
  async function update(args, force = false) {
    if (args) { const { logText, ...rest } = args; ctx = rest; args = { logText }; }
    if (!ctx) return null;
    await ensureWiki();
    if (fs.existsSync(F.scanFlag)) { // the window's Scan now button
      fs.rmSync(F.scanFlag, { force: true });
      if (plan) await scan(null);
    }
    const sig = [stamp(ctx.gameLog), stamp(F.overrides), stamp(F.ships), stamp(F.scans), wiki.places.length].join('|');
    if (force || sig !== planSig || !plan) {
      planSig = sig;
      rebuild(args?.logText ?? (fs.existsSync(ctx.gameLog) ? fs.readFileSync(ctx.gameLog, 'utf8') : ''), ctx.gameLog);
    }
    view = readJson(F.view, view);
    const rendered = {};
    for (const dev of Object.keys(devs)) rendered[dev] = await renderDev(dev, force);
    return {
      contracts: plan.contracts.length, stops: plan.stops.length, totalKm: plan.totalKm, ship: plan.ship?.name || null,
      flags: plan.flags.length, errors: wiki.errors, view, rendered,
      images: Object.fromEntries(Object.entries(devs).map(([d, v]) => [d, path.join(out, v.file + '.png')])),
      buttons: { connected, error: buttonError },
      message: message ? { text: message, at: new Date(messageAt).toISOString() } : null,
    };
  }

  let reader = null;
  if (buttons) reader = startButtons(Object.fromEntries(Object.entries(MFDS.devices).map(([d, v]) => [d, v.usb.toLowerCase()])), press, {
    onDevices: list => { connected = list; buttonError = ''; },
    onError: e => { buttonError = e; log('MFD buttons: ' + e); },
  });
  return { update, press, scan, stop: () => reader?.stop(), get plan() { return plan; }, get wiki() { return wiki; },
    get message() { return message ? { text: message, at: new Date(messageAt).toISOString() } : null; }, get scanning() { return scanning; },
    get buttons() { return { connected, error: buttonError }; }, get views() { return Object.fromEntries(Object.keys(devs).map(d => [d, viewOf(d)])); }, renderAll: () => Promise.all(Object.keys(devs).map(d => renderDev(d, true))) };
}
