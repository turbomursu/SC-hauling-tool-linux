// The planner program (src/app.mjs + app.html), run on a copy of test data.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { applyFix, shipSettings, saveShipSettings, parseScu } from '../src/fixes.mjs';

const plan = {
  jobs: {
    'm1/dropoff_x_0': { mission: 'm1', tag: 'A', title: 'Haul', cargo: 'Scrap', scu: 10, pickup: 'm1/pickup_x_0', from: 'Port Tressler', to: 'Everus Harbor', pickedUp: false },
    'm1/dropoff_x_1': { mission: 'm1', tag: 'A', title: 'Haul', cargo: 'Scrap', scu: 5, pickup: 'm1/pickup_x_0', from: null, to: 'Ruin Station', pickedUp: true },
    manual_k1: { mission: null, manual: 'k1', tag: 'B', title: 'Mine', cargo: 'Stims', scu: 4, pickup: null, from: 'A', to: 'B' },
  },
  stops: [{ place: { name: 'Port Tressler' }, unload: [], load: ['m1/dropoff_x_0'] }, { place: { name: 'Everus Harbor' }, unload: ['m1/dropoff_x_0'], load: [] }],
};

test('planner fixes: contract edits and ship settings', () => {
  const a = applyFix({}, { type: 'edit', id: 'm1/dropoff_x_0', cargo: 'Scrap', scu: '12', from: 'Seraphim Station', to: 'Everus Harbor' }, plan);
  expect(a.amounts).toEqual({ 'm1/dropoff_x_0': { scu: 12, cargo: 'Scrap' } });
  expect(a.places).toEqual({ 'm1/pickup_x_0': 'Seraphim Station' }); // the pickup is fixed on its own objective
  // On board: the pickup can't be changed; an unchanged lot leaves no fix.
  expect(applyFix({}, { type: 'edit', id: 'm1/dropoff_x_1', cargo: 'Scrap', scu: '5', from: 'X', to: 'Ruin Station' }, plan)).toMatchObject({ amounts: {}, places: {} });
  const m = applyFix({ manual: [{ id: 'k1', title: 'Mine', cargo: 'Stims', scu: 4, from: 'A', to: 'B' }] }, { type: 'edit', id: 'manual_k1', title: '', cargo: 'Waste', scu: '', from: 'A', to: 'C' }, plan);
  expect(m.manual).toEqual([{ id: 'k1', title: 'Mine', cargo: 'Waste', scu: null, from: 'A', to: 'C' }]);
  expect(applyFix(applyFix({}, { type: 'done', id: 'x' }, plan), { type: 'done', id: 'x' }, plan).done).toEqual([]);
  expect(applyFix({}, { type: 'stopDone', stop: 0 }, plan).done).toEqual(['m1/pickup_x_0']);
  expect(applyFix({}, { type: 'hide', id: 'm1/dropoff_x_0' }, plan).hidden).toEqual(['m1']);
  const added = applyFix({}, { type: 'add', title: '', cargo: 'Gold', scu: '8', from: '', to: 'Lorville' }, plan).manual[0];
  expect(added).toMatchObject({ title: 'Manual', cargo: 'Gold', scu: 8, from: '', to: 'Lorville' });
  expect(() => applyFix({}, { type: 'add', to: '' }, plan)).toThrow('drop-off');
  expect(() => parseScu('1.5')).toThrow('whole number');
  expect(applyFix({ ship: 's', hidden: ['m'], done: ['d'], amounts: { a: {} } }, { type: 'clear' }, plan)).toMatchObject({ ship: 's', hidden: [], done: [], amounts: {}, manual: [] });
  // Ship settings: older copies in overrides.json are read (and { scu, maxBox } turned into box spots), then moved out on save.
  expect(shipSettings({}, { access: { c2: ['rear'] }, offGrid: { c2: { scu: 70, maxBox: 32 } } }, 'c2')).toEqual({ access: ['rear'], offGrid: { 32: 2, 4: 1, 2: 1 } });
  const saved = saveShipSettings({}, { access: { c2: ['rear'] }, offGrid: { c2: {} } }, 'c2', ['front, rear,bogus', ''], { 32: 2, 4: '3', 8: -1 });
  expect(saved.ships.c2).toEqual({ access: ['front,rear', ''], offGrid: { 4: 3, 32: 2 } });
  expect(saved.overrides).toMatchObject({ access: {}, offGrid: {} });
});

const DIR = path.resolve('test-results', 'hauling-app');
const now = new Date().toISOString();
const cache = data => JSON.stringify({ fetched: now, data });
let proc = null, url = '';
// Test data: wiki caches (places, ships, cargo, boxes) and one manual contract on the Raft.
function seed(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'places.json'), cache([
    { id: 'pt', name: 'Port Tressler', type: 'Station', system: 'stanton', x: 1e9, y: 0, z: 0 },
    { id: 'rs', name: 'Ruin Station', type: 'Station', system: 'pyro', x: 5e9, y: 0, z: 0 },
    { id: 'eh', name: 'Everus Harbor', type: 'Station', system: 'stanton', x: 2e9, y: 0, z: 0 },
  ]));
  fs.writeFileSync(path.join(dir, 'cargo-ships.json'), cache([
    { name: 'Raft', slug: 'argo-raft', capacity: 192, grids: [{ w: 8, h: 2, l: 12, scu: 192, maxBox: 16, external: true }] },
    { name: 'C2 Hercules Starlifter', slug: 'crus-starlifter-c2', capacity: 696, grids: [{ w: 8, h: 4, l: 15, scu: 480, maxBox: 32, external: false }] },
  ]));
  fs.writeFileSync(path.join(dir, 'commodities.json'), cache(['Scrap', 'Hydrogen Fuel', 'Stims']));
  fs.writeFileSync(path.join(dir, 'boxes.json'), cache({ 1: [1, 1, 1], 2: [1, 1, 2], 4: [2, 1, 2], 8: [2, 2, 2], 16: [2, 2, 4], 24: [2, 2, 6], 32: [2, 2, 8] }));
  fs.writeFileSync(path.join(dir, 'overrides.json'), JSON.stringify({ ship: 'argo-raft', manual: [{ id: 'k1', title: 'Mine', cargo: 'Stims', scu: 4, from: 'Everus Harbor', to: 'Port Tressler' }] }));
}

test.describe('desktop planner window', () => {
  test.beforeAll(async () => {
    seed(DIR);
    proc = spawn(process.execPath, ['src/app.mjs', '--no-window', '--data', DIR, '--game-log', 'tests/fixtures/game-log-hauling.log'], { stdio: 'pipe' });
    const lock = path.join(DIR, 'desktop', 'app.json');
    for (let i = 0; i < 100 && !fs.existsSync(lock); i++) await new Promise(r => setTimeout(r, 100));
    const { port, token } = JSON.parse(fs.readFileSync(lock, 'utf8'));
    url = `http://127.0.0.1:${port}/?t=${token}`;
  });
  test.afterAll(() => { proc?.kill(); });

  test('only the window gets in: the launch token is needed', async ({ request }) => {
    const base = url.replace(/\/\?t=.*/, '');
    expect((await request.get(base + '/')).status()).toBe(403);
    expect((await request.get(base + '/api/state')).status()).toBe(403);
    expect((await request.post(base + '/api/act', { data: { type: 'clear' } })).status()).toBe(403);
  });

  test('route and cargo side by side; contracts fixed in the window go to the shared files', async ({ page }) => {
    await page.goto(url);
    await expect(page.locator('#summary')).toContainText('contracts, ');
    await expect(page.locator('#ship')).toHaveValue('Raft (192 SCU)');
    const stops = page.frameLocator('#stopsFrame');
    await expect(stops.locator('[data-stop]').first()).toBeVisible();
    const n = await stops.locator('[data-stop]').count();
    expect(n).toBeGreaterThan(2);
    // Clicking a stop selects it; the cargo page follows.
    await stops.locator('[data-stop="1"]').click();
    await expect(page.locator('#stopInfo')).toContainText('Stop 2 of');
    await expect(stops.locator('[data-stop="1"]')).toHaveClass(/sel/);
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#stopInfo')).toContainText('Stop 3 of');
    await expect(page.frameLocator('#cargoFrame').locator('.cells').first()).toBeVisible();

    // Zoom: each page on its own (buttons, Ctrl + wheel), both with + / − / 0; kept for the next start.
    const pageZoom = frame => page.frameLocator(frame).locator('html').evaluate(el => /** @type {HTMLElement} */ (el).style.zoom);
    const cargoPct = page.locator('#cargoPane .zoom .pct');
    await expect(cargoPct).toHaveText('125%');
    await page.locator('#cargoPane .zoom button[data-step="1"]').click();
    await expect(cargoPct).toHaveText('140%');
    await expect.poll(() => pageZoom('#cargoFrame')).toBe('1.4');
    expect(await pageZoom('#stopsFrame')).toBe('1.25');
    await page.locator('#stopsFrame').hover();
    await page.keyboard.down('Control'); await page.mouse.wheel(0, 100); await page.keyboard.up('Control');
    await expect(page.locator('#stopsPane .zoom .pct')).toHaveText('110%');
    await expect.poll(() => pageZoom('#stopsFrame')).toBe('1.1');
    await page.locator('#prev').focus();
    await page.keyboard.press('Minus');
    await expect(page.locator('#stopsPane .zoom .pct')).toHaveText('100%');
    await expect(cargoPct).toHaveText('125%');
    await page.reload();
    await expect(page.locator('#stopsPane .zoom .pct')).toHaveText('100%');
    await page.keyboard.press('0');
    await expect(page.locator('#stopsPane .zoom .pct')).toHaveText('125%');
    await expect(cargoPct).toHaveText('125%');

    // Mark stop done: no confirmation popup; the stop leaves the plan and the message says how to undo it.
    const popups = [];
    page.on('dialog', d => { popups.push(d.message()); d.dismiss(); });
    const stopsBefore = Number((await page.locator('#stopInfo').textContent()).match(/of (\d+)/)[1]);
    await page.locator('#stopDone').click();
    await expect(page.locator('#message')).toContainText('marked done');
    await expect(page.locator('#message')).toContainText('Mark done / not done on the Contracts tab');
    await expect(page.locator('#stopInfo')).not.toContainText(`of ${stopsBefore}:`);
    expect(popups).toEqual([]);
    expect(JSON.parse(fs.readFileSync(path.join(DIR, 'overrides.json'), 'utf8')).done.length).toBeGreaterThan(0);
    await page.locator('#prev').focus(); // back to the first stop for what follows
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft');

    // Contracts: edit a lot's SCU; the fix lands in overrides.json and the plan follows.
    await page.getByRole('tab', { name: 'Contracts' }).click();
    const row = page.locator('#jobs tr', { hasText: 'Stims' });
    await row.dblclick();
    await expect(page.locator('#jobDialog')).toBeVisible();
    await page.locator('#f_scu').fill('x');
    await page.locator('#jobDialog button[value="ok"]').click();
    await expect(page.locator('#jobErr')).toHaveText('SCU must be a whole number.');
    await page.locator('#f_scu').fill('6');
    await page.locator('#jobDialog button[value="ok"]').click();
    await expect(page.locator('#jobDialog')).toBeHidden();
    await expect(row.locator('td').nth(2)).toHaveText('6');
    expect(JSON.parse(fs.readFileSync(path.join(DIR, 'overrides.json'), 'utf8')).manual[0]).toMatchObject({ id: 'k1', scu: 6 });

    // The Raft's grid is external: no overloading.
    await page.locator('#accessBtn').click();
    await expect(page.locator('#offNote')).toContainText('Not possible');
    await page.locator('#accessDialog button[value="cancel"]').click();

    // Changing the ship.
    await page.locator('#ship').fill('C2 Hercules Starlifter (696 SCU)');
    await page.locator('#ship').press('Enter');
    await expect.poll(() => JSON.parse(fs.readFileSync(path.join(DIR, 'overrides.json'), 'utf8')).ship).toBe('crus-starlifter-c2');
    await page.locator('#accessBtn').click();
    await page.locator('[data-off="32"]').fill('2');
    await expect(page.locator('#offNote')).toHaveText("Off grid: 64 SCU on top of the grids' 696 SCU.");
    await page.locator('#accessDialog button[value="ok"]').click();
    await expect(page.locator('#summary')).toContainText('+64 SCU off grid');
    expect(JSON.parse(fs.readFileSync(path.join(DIR, 'ship-settings.json'), 'utf8'))['crus-starlifter-c2']).toEqual({ access: ['rear'], offGrid: { 32: 2 } });
  });
});

test('desktop planner: the game folder is found in the usual place and can be changed', async ({ request }) => {
  const home = path.resolve('test-results', 'hauling-home'), lib = path.join(home, 'library'), other = path.join(home, 'D-drive', 'StarCitizen', 'LIVE');
  fs.rmSync(home, { recursive: true, force: true });
  for (const dir of [path.join(lib, 'LIVE'), other]) { fs.mkdirSync(dir, { recursive: true }); fs.copyFileSync('tests/fixtures/game-log-hauling.log', path.join(dir, 'Game.log')); }
  fs.mkdirSync(path.join(home, 'hauling'), { recursive: true });
  for (const f of ['places', 'cargo-ships', 'commodities', 'boxes']) fs.copyFileSync(path.join(DIR, f + '.json'), path.join(home, 'hauling', f + '.json'));
  const p = spawn(process.execPath, ['src/app.mjs', '--no-window', '--home', home], { stdio: 'pipe', env: { ...process.env, SC_HAULING_LIBRARY: lib } });
  try {
    const lock = path.join(home, 'hauling', 'desktop', 'app.json');
    for (let i = 0; i < 100 && !fs.existsSync(lock); i++) await new Promise(r => setTimeout(r, 100));
    const { port, token } = JSON.parse(fs.readFileSync(lock, 'utf8'));
    const base = `http://127.0.0.1:${port}`, headers = { 'x-token': token };
    const first = await (await request.get(base + '/api/state', { headers })).json();
    expect(first.game).toMatchObject({ name: 'LIVE', logFound: true, gameLog: path.join(lib, 'LIVE', 'Game.log') });
    expect(first.version).toBe('dev');
    const bad = await request.post(base + '/api/act', { headers, data: { type: 'gameFolder', root: home } });
    expect(bad.status()).toBe(400);
    expect((await bad.json()).error).toContain('No Star Citizen game files');
    const moved = await (await request.post(base + '/api/act', { headers, data: { type: 'gameFolder', root: other } })).json();
    expect(moved.game).toMatchObject({ logFound: true, gameLog: path.join(other, 'Game.log') });
    expect(moved.game.folders.filter(f => f.active).map(f => f.root)).toEqual([other]);
    const saved = JSON.parse(fs.readFileSync(path.join(home, 'game-settings.json'), 'utf8'));
    expect(saved.installs.find(i => i.id === saved.active).root).toBe(other);
  } finally { p.kill(); }
});

test('MFD mode: both MFD pages drawn, buttons assigned by pressing, screens and bezel spacing chosen in the window', async ({ request, page }) => {
  const data = path.resolve('test-results', 'hauling-mfd'), out = path.join(data, 'mfd');
  seed(data);
  // Settings from 1.0.0 (no "offered"): the contracts button is added where Left 2 (button3) is free.
  fs.mkdirSync(out, { recursive: true });
  const old = { toggle: 'button1', prev: 'button12', next: 'button14', page: 'button16', done: 'button18', scan: 'button20', layerUp: 'button10', layerDown: 'button11' };
  fs.writeFileSync(path.join(out, 'settings.json'), JSON.stringify({ haulingButtons: { 'mfd-l': { ...old, scan: 'button3' }, 'mfd-r': old }, osbSpacing: 0.15, screens: { L: 'auto', R: 'auto' } }));
  const p = spawn(process.execPath, ['src/app.mjs', '--mode', 'mfd', '--no-window', '--no-screens', '--data', data, '--game-log', 'tests/fixtures/game-log-hauling.log'], { stdio: 'pipe' });
  try {
    const lock = path.join(data, 'desktop', 'app.json');
    for (let i = 0; i < 100 && !fs.existsSync(lock); i++) await new Promise(r => setTimeout(r, 100));
    const { port, token } = JSON.parse(fs.readFileSync(lock, 'utf8'));
    const base = `http://127.0.0.1:${port}`, headers = { 'x-token': token };
    const png = f => path.join(out, f + '.png');
    for (let i = 0; i < 300 && !(fs.existsSync(png('hauling-l')) && fs.existsSync(png('hauling-r'))); i++) await new Promise(r => setTimeout(r, 100));
    for (const f of ['hauling-l', 'hauling-r']) {
      const b = fs.readFileSync(png(f));
      expect([b.readUInt32BE(16), b.readUInt32BE(20)]).toEqual([768, 768]);
    }
    expect(fs.readFileSync(path.join(out, 'hauling-l.html'), 'utf8')).toContain('MFD LEFT'); // STOPS on the left
    expect(fs.readFileSync(path.join(out, 'hauling-r.html'), 'utf8')).toMatch(/class="gr"/); // CARGO on the right
    let s = await (await request.get(base + '/api/state', { headers })).json();
    expect(s.mode).toBe('mfd');
    expect(s.mfd.buttons['mfd-r']).toMatchObject({ next: 'button14', prev: 'button12', scan: 'button20', contracts: 'button3' });
    expect(s.mfd.buttons['mfd-l'].contracts).toBeUndefined(); // Left 2 was taken
    expect(JSON.parse(fs.readFileSync(path.join(out, 'settings.json'), 'utf8')).offered).toContain('contracts');
    expect(s.mfd.choice).toEqual({ L: 'auto', R: 'auto' });

    // Assign: the window asks, the next press of that MFD is taken (the press is what hauling.mjs writes).
    await request.post(base + '/api/act', { headers, data: { type: 'mfdAssign', dev: 'mfd-r', action: 'done' } });
    s = await (await request.get(base + '/api/state', { headers })).json();
    expect(s.mfd.assigning).toEqual({ dev: 'mfd-r', action: 'done' });
    const pending = JSON.parse(fs.readFileSync(path.join(out, 'assign.json'), 'utf8'));
    fs.writeFileSync(path.join(out, 'assign.json'), JSON.stringify({ ...pending, button: 'button14' }));
    await expect.poll(async () => JSON.parse(fs.readFileSync(path.join(out, 'settings.json'), 'utf8')).haulingButtons['mfd-r'], { timeout: 10000 })
      .toMatchObject({ done: 'button14' });
    const buttons = JSON.parse(fs.readFileSync(path.join(out, 'settings.json'), 'utf8')).haulingButtons['mfd-r'];
    expect(buttons.next).toBeUndefined(); // one action per button
    await expect.poll(() => fs.readFileSync(path.join(out, 'hauling-r.html'), 'utf8'), { timeout: 15000 }).toMatch(/style="left:35\.00%">DONE/); // Bottom 2

    expect((await request.post(base + '/api/act', { headers, data: { type: 'mfdScreen', role: 'L', screen: 'C:\\x' } })).status()).toBe(400);
    await request.post(base + '/api/act', { headers, data: { type: 'mfdScreen', role: 'L', screen: '0,1080,768,1024' } });
    await request.post(base + '/api/act', { headers, data: { type: 'mfdSpacing', spacing: 0.5 } });
    const saved = JSON.parse(fs.readFileSync(path.join(out, 'settings.json'), 'utf8'));
    expect(saved.screens).toEqual({ L: '0,1080,768,1024', R: 'auto' });
    expect(saved.osbSpacing).toBe(0.18); // clamped

    // The window shows the MFDs dialog with both pages.
    await page.goto(`${base}/?t=${token}`);
    await page.getByRole('button', { name: 'MFDs…' }).click();
    await expect(page.locator('#mfdCols .mfd')).toHaveCount(2);
    await expect(page.locator('#mfdCols button[data-dev="mfd-r"][data-action="done"]')).toHaveText('Button 14 (Bottom 2)');
    expect(await page.locator('#mfdCols img').first().evaluate(img => /** @type {HTMLImageElement} */ (img).naturalWidth)).toBe(768);
    await expect(page.locator('#mfdCols select[data-role="L"]')).toHaveValue('0,1080,768,1024');

    // Clicking a page enlarges it: Fit first, then zoom steps of its real size.
    await page.locator('#mfdCols img[data-dev="mfd-r"]').click();
    await expect(page.locator('#zoomDialog')).toBeVisible();
    await expect(page.locator('#zoomTitle')).toHaveText('MFD RIGHT');
    await expect(page.locator('#zoomFit')).toHaveText('Fit');
    await page.locator('#zoomIn').click();
    const pct = Number((await page.locator('#zoomFit').textContent()).replace('%', ''));
    expect(pct).toBeGreaterThan(50);
    await page.locator('#zoomIn').click();
    await expect(page.locator('#zoomFit')).not.toHaveText(pct + '%');
    await page.keyboard.press('0');
    await expect(page.locator('#zoomFit')).toHaveText('Fit');
    await page.locator('#zoomDialog button[value="close"]').click();
    await expect(page.locator('#zoomDialog')).toBeHidden();
  } finally { p.kill(); }
});

test('MFD contracts page: its button opens it, Prev / Next scroll the contracts, the button again goes back', async () => {
  const { createHauling } = await import('../src/hauling.mjs');
  const data = path.resolve('test-results', 'hauling-contracts'), out = path.join(data, 'mfd');
  seed(data);
  const o = JSON.parse(fs.readFileSync(path.join(data, 'overrides.json'), 'utf8'));
  o.manual.push({ id: 'k2', title: 'Second', cargo: 'Scrap', scu: 8, from: 'Port Tressler', to: 'Everus Harbor' });
  fs.writeFileSync(path.join(data, 'overrides.json'), JSON.stringify(o));
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'settings.json'), JSON.stringify({ haulingButtons: { 'mfd-l': { contracts: 'button3', next: 'button14', prev: 'button12', page: 'button16', done: 'button18' } } }));
  const pages = {};
  const h = createHauling({ data, out, buttons: false, render: async (html, png) => { pages[path.basename(png)] = html; } });
  const { MARKERS } = await import('../src/hauling.mjs');
  await h.update({ gameLog: 'tests/fixtures/game-log-hauling.log', logText: fs.readFileSync('tests/fixtures/game-log-hauling.log', 'utf8'), markers: { 'mfd-l': MARKERS, 'mfd-r': MARKERS }, spacing: 0.15, size: 768 }, true);
  const settle = () => new Promise(r => setTimeout(r, 50));
  expect(h.views['mfd-l'].page).toBe('stops');
  h.press('mfd-l', 'button3'); await settle();
  expect(h.views['mfd-l']).toMatchObject({ page: 'contracts', back: 'stops', row: 0 });
  let html = pages['hauling-l.png'];
  expect(html).toContain('SCU left');
  expect(html).toMatch(/>Mine<\/span>/);
  expect(html).toContain('4 SCU Stims · Everus Harbor (');
  expect(html).toMatch(/>ROUTE</); // the contracts button now goes back
  expect(html).not.toMatch(/>DONE</); // stop actions are off on this page
  h.press('mfd-l', 'button14'); await settle(); // Next scrolls
  expect(h.views['mfd-l'].row).toBe(1);
  h.press('mfd-l', 'button18'); await settle(); // Done does nothing here
  expect(JSON.parse(fs.readFileSync(path.join(data, 'overrides.json'), 'utf8')).done).toBeUndefined();
  h.press('mfd-l', 'button3'); await settle();
  expect(h.views['mfd-l'].page).toBe('stops');
  expect(pages['hauling-l.png']).toMatch(/>CONTRACTS</);
  h.stop();
});
