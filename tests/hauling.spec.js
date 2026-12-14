import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { parseMissions, parseDeliver, activeHauls, objectiveInfo } from '../src/missions.mjs';
import { makeResolver, matchName, stripWhere, BOX_FALLBACK, fixShips } from '../src/wiki.mjs';
import { planRoute } from '../src/route.mjs';
import { splitBoxes, planLoading, offGridSpots } from '../src/packing.mjs';
import { buildHaulPlan, gridAccess } from '../src/plan.mjs';
import { parseScan, attachScan, objectiveTexts } from '../src/scan.mjs';
import { buildHaulingPage, fmtDist, contractStops, cargoCode, cargoCodes } from '../src/page.mjs';
import { makeHidParser } from '../src/buttons.mjs';
import { toggleViews } from '../src/hauling.mjs';

const LOG = fs.readFileSync(new URL('./fixtures/game-log-hauling.log', import.meta.url), 'utf8');
const A = 'd4b691b4-aa4d-4dae-9348-4a2b7e32e1a8'; // Port Tressler: Waste delivered, Scrap on board
const B = 'b8f72131-3346-441c-ad71-b1242a47ab22'; // Ruin Station: two of three drops left, same template as C
const C = 'ed3ba320-d9eb-4c75-93fc-d984296fe9e5'; // completed

test('contracts come from Game.log: texts, states, and template ids that repeat across contracts', () => {
  const ms = parseMissions(LOG);
  expect(activeHauls(ms).map(m => m.id).sort()).toEqual([A, B].sort());
  expect(ms[C].state).toBe('complete');
  expect(ms[A].title).toBe('Rookie Rank - Direct Medium Cargo Haul');
  const a = Object.values(ms[A].objectives);
  expect(a.filter(o => o.kind === 'dropoff').map(o => [o.total, o.cargo, o.place, o.state])).toEqual(
    expect.arrayContaining([[40, 'Waste', 'Port Tressler', 'complete'], [49, 'Scrap', 'Port Tressler', 'pending']]));
  // B and C share objective ids; C's completions must not leak into B.
  const b = ms[B].objectives;
  const sharedId = Object.keys(b).find(id => id.startsWith('dropoff_') && id.endsWith('_0'));
  expect(ms[C].objectives[sharedId]).toBeTruthy();
  expect(b[sharedId]).toMatchObject({ total: 288, cargo: 'Hydrogen Fuel', state: 'active' });
  expect(Object.values(b).filter(o => o.kind === 'dropoff' && o.state === 'complete').map(o => o.cargo)).toEqual(['Cobalt']);
  expect(Object.values(b).find(o => o.kind === 'pickup' && o.pos)).toBeTruthy();
});

test('objective texts and ids', () => {
  expect(parseDeliver('Deliver 0/21 SCU of Construction Materials to Everus Harbor above Hurston: ')).toEqual(
    { done: 0, total: 21, cargo: 'Construction Materials', unit: 'SCU', place: 'Everus Harbor above Hurston' });
  expect(parseDeliver('Deliver 2/6 Cargo Boxes to Area18')).toMatchObject({ done: 2, total: 6, unit: 'boxes', place: 'Area18' });
  expect(objectiveInfo('dropoff_64bd2a3e-54cd-48c4-99c3-d0a4fe687e29_1')).toMatchObject({ kind: 'dropoff', phase: '64bd2a3e-54cd-48c4-99c3-d0a4fe687e29' });
  expect(stripWhere('HDPC-Farnesway on Hurston')).toBe('HDPC-Farnesway');
  expect(matchName('HOPC-Farnesway', ['HDPC-Farnesway', 'HDMS-Edmond']).name).toBe('HDPC-Farnesway');
  expect(matchName('Nowhere at all', ['HDPC-Farnesway'])).toBeNull();
});

test('marker positions resolve in a rotated zone frame, and clinics lose close calls', () => {
  const planet = { id: 'p', name: 'Crusader', type: 'Planet', system: 'stanton', x: 2e10, y: 3e10, z: 0 };
  const at = (id, name, type, dx, dy, dz) => ({ id, name, type, system: 'stanton', x: planet.x + dx, y: planet.y + dy, z: dz });
  const places = [planet, at('s', 'Seraphim Station', 'Station', 300000, 400000, 1000), at('o', 'Orison', 'City', -500000, 100000, 2000),
    at('c', 'Orison Clinic', 'Outpost', -500300, 100200, 2100)];
  const turn = ([x, y, z], a) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a), z];
  const resolveAll = makeResolver(places);
  const [s, o, none] = resolveAll([turn([300000, 400000, 1000], Math.PI / 2), turn([-500000 + 6000, 100000, 2000 + 7000], Math.PI / 2), [9e6, 0, 0]]);
  expect(s).toMatchObject({ name: 'Seraphim Station', frame: 'Crusader' });
  expect(s.km).toBeLessThan(0.01);
  expect(o.name).toBe('Orison');
  expect(none).toBeNull();
});

const place = (key, x, system = 'stanton') => ({ key, name: key, system, pos: { x, y: 0, z: 0 } });
const km = 1000;

test('route: pickups before their own drop-offs, deliveries mixed in when shorter, unload before load', () => {
  // A: pick up at P1, deliver at D1 next door; B: pick up at D1, deliver far away. Visiting D1 delivers A and loads B.
  const P1 = place('P1', 0), D1 = place('D1', 100 * km), D2 = place('D2', 1000 * km);
  const r = planRoute([{ id: 'A', scu: 10, from: P1, to: D1 }, { id: 'B', scu: 20, from: D1, to: D2 }], { capacity: 25 });
  expect(r.stops.map(s => s.place.key)).toEqual(['P1', 'D1', 'D2']);
  expect(r.stops[1]).toMatchObject({ unload: ['A'], load: ['B'], onBoard: 20 }); // fits only because A left first
  expect(r.exact).toBe(true);
  expect(r.totalKm).toBeCloseTo(1000, 0);
  // On-board cargo (no pickup) is delivered on the way to a pickup instead of after it.
  const r2 = planRoute([{ id: 'X', scu: 5, from: null, to: place('near', 50 * km) }, { id: 'Y', scu: 5, from: place('far', 500 * km), to: place('farther', 600 * km) }]);
  expect(r2.stops.map(s => s.place.key)).toEqual(['near', 'far', 'farther']);
});

test('route: capacity forces a delivery before the next pickup; too big and unknown lots are flagged', () => {
  const P1 = place('P1', 0), P2 = place('P2', 10 * km), D1 = place('D1', 20 * km), D2 = place('D2', 30 * km);
  const r = planRoute([{ id: 'A', scu: 30, from: P1, to: D1 }, { id: 'B', scu: 30, from: P2, to: D2 }], { capacity: 40 });
  for (const s of r.stops) expect(s.onBoard).toBeLessThanOrEqual(40);
  const order = r.stops.map(s => s.place.key);
  expect(order.indexOf('D1')).toBeLessThan(order.indexOf('P2'));
  const big = planRoute([{ id: 'Z', scu: 100, from: P1, to: D1 }, { id: 'Q', scu: null, from: P2, to: D2 }], { capacity: 40 });
  expect(big.flags).toEqual(expect.arrayContaining([expect.objectContaining({ job: 'Z', kind: 'over-capacity', trips: 3 }), expect.objectContaining({ job: 'Q', kind: 'unknown-scu' })]));
});

test('loading: fewest boxes, from the front with later drop-offs first, nothing on top of empty space', () => {
  expect(splitBoxes(21, 16)).toEqual([16, 4, 1]);
  expect(splitBoxes(8, 4)).toEqual([4, 4]); // the freight elevator: biggest first up to the contract's limit
  expect(splitBoxes(7, 4)).toEqual([4, 2, 1]);
  expect(splitBoxes(64, 32)).toEqual([32, 32]);
  const raft = { name: 'Raft', capacity: 192, grids: [{ w: 8, h: 2, l: 12, scu: 192, maxBox: 16, access: ['rear'] }] };
  const P = place('P', 0), D1 = place('D1', 10 * km), D2 = place('D2', 20 * km);
  const jobs = [{ id: 'near', scu: 64, from: P, to: D1 }, { id: 'far', scu: 64, from: P, to: D2 }];
  const route = planRoute(jobs, { capacity: 192 });
  const info = { near: { scu: 64, maxBox: 16 }, far: { scu: 64, maxBox: 16 } };
  const [first] = planLoading(route, info, raft, { boxes: BOX_FALLBACK });
  expect(first.fits).toBe(true);
  expect(first.boxes.every(b => b.scu === 16)).toBe(true);
  // The elevator's boxes are never split to fit: 32 SCU boxes have no grid on the Raft (max 16) and are left over.
  const [big] = planLoading(route, { near: { scu: 64, maxBox: 32 }, far: { scu: 64, maxBox: 32 } }, raft, { boxes: BOX_FALLBACK });
  expect(big).toMatchObject({ fits: false, missingScu: 128 });
  expect(big.leftOver.map(b => b.scu)).toEqual([32, 32, 32, 32]);
  // Without a known limit (no scan), the biggest box the ship takes is assumed.
  expect(planLoading(route, { near: { scu: 64 }, far: { scu: 64 } }, raft, { boxes: BOX_FALLBACK })[0]).toMatchObject({ fits: true });
  const deepest = id => Math.min(...first.boxes.filter(b => b.job === id).map(b => b.z));
  expect(deepest('far')).toBeLessThan(deepest('near')); // rear door: z = 0 is the far end
  // No box for a later stop sits between a box for an earlier stop and the door.
  const overlap = (a, b, p, n) => a[p] < b[p] + b[n] && b[p] < a[p] + a[n];
  for (const e of first.boxes.filter(b => b.job === 'near')) for (const l of first.boxes.filter(b => b.job === 'far')) {
    if (overlap(e, l, 'x', 'w') && overlap(e, l, 'y', 'h')) expect(l.z).toBeLessThan(e.z);
  }
  for (const b of first.boxes) if (b.y > 0) expect(first.boxes.some(u => u.y + u.h === b.y && u.x <= b.x && u.z <= b.z)).toBe(true);
  // With only one door, filling starts at the opposite side; with doors at both ends, at the front of the ship.
  const plan = access => planLoading(route, info, { ...raft, grids: [{ ...raft.grids[0], access }] }, { boxes: BOX_FALLBACK })[0].boxes;
  const key = boxes => boxes.map(b => `${b.job} ${b.x},${b.y},${b.z}`).sort();
  expect(key(plan(['front']))).toEqual(key(plan(['rear']).map(b => ({ ...b, z: 12 - b.z - b.l })))); // mirrored
  expect(key(plan(['front', 'rear']))).toEqual(key(plan(['rear'])));
  expect(key(plan(['rear', 'top']))).toEqual(key(plan(['rear']))); // an open top is not a door
  const left = plan(['left']), far = left.filter(b => b.job === 'far'), near = left.filter(b => b.job === 'near');
  // Left door: filled from the right, so no box for the later stop is between one for the earlier stop and the door.
  expect(Math.max(...far.map(b => b.x + b.w))).toBe(8);
  for (const e of near) for (const l of far) if (overlap(e, l, 'z', 'l') && overlap(e, l, 'y', 'h')) expect(e.x + e.w).toBeLessThanOrEqual(l.x);
});

test('loading: boxes are stacked by stop, open top or not, and go only into grids that take their size', () => {
  const P = place('P', 0), D1 = place('D1', 10 * km), D2 = place('D2', 20 * km);
  const route = planRoute([{ id: 'near', scu: 8, from: P, to: D1 }, { id: 'far', scu: 8, from: P, to: D2 }]);
  const info = { near: { scu: 8, maxBox: 1 }, far: { scu: 8, maxBox: 1 } };
  // An external 4x2x4 grid, open on every side, loaded with 1 SCU boxes: from the front, the later stop first, each
  // stacked to the top (the open top does not make it fill layer by layer).
  const open = { grids: [{ w: 4, h: 2, l: 4, scu: 32, maxBox: 32, external: true, access: gridAccess({ external: true }) }] };
  const [o] = planLoading(route, info, open, { boxes: BOX_FALLBACK });
  expect(o.boxes.filter(b => b.job === 'far').every(b => b.z === 0)).toBe(true);
  expect(o.boxes.filter(b => b.job === 'near').every(b => b.z === 1)).toBe(true);
  // Behind a rear door, a stack is built up before the next is started: 4 SCU boxes (one cell high) two to a stack.
  const rear = { grids: [{ w: 8, h: 2, l: 6, scu: 96, maxBox: 16, access: ['rear'] }] };
  const [s] = planLoading(route, { near: { scu: 8, maxBox: 4 }, far: { scu: 8, maxBox: 4 } }, rear, { boxes: BOX_FALLBACK });
  expect(s.boxes.map(b => `${b.job} x${b.x} y${b.y} z${b.z}`).sort()).toEqual(['far x0 y0 z0', 'far x0 y1 z0', 'near x2 y0 z0', 'near x2 y1 z0']);
  // A small grid that takes 2 SCU boxes at most and a big one: 16 SCU boxes use the big grid, not 2 SCU pieces.
  const cat = { grids: [{ w: 2, h: 1, l: 2, scu: 4, maxBox: 2, access: ['left'] }, { w: 2, h: 2, l: 4, scu: 16, maxBox: 16, access: ['rear'] }] };
  const r2 = planRoute([{ id: 'a', scu: 16, from: P, to: D1 }, { id: 'b', scu: 4, from: P, to: D1 }]);
  const [c] = planLoading(r2, { a: { scu: 16, maxBox: 16 }, b: { scu: 4, maxBox: 2 } }, cat, { boxes: BOX_FALLBACK });
  expect(c.boxes.map(b => `${b.scu}@${b.grid}`).sort()).toEqual(['16@1', '2@0', '2@0']);
  expect(c.fits).toBe(true);
  const [tooMuch] = planLoading(planRoute([{ id: 'a', scu: 30, from: P, to: D1 }]), { a: { scu: 30, maxBox: 16 } }, cat, { boxes: BOX_FALLBACK });
  expect(tooMuch).toMatchObject({ fits: false, missingScu: 12 }); // 16 + 2 fit; the 8 and the 4 have no room
  expect(tooMuch.leftOver.map(b => b.scu).sort((a, b) => b - a)).toEqual([8, 4]);
  // Overloading: once the grid is full, boxes up to the off-grid size go outside it, until the allowance is used.
  const tiny = { grids: [{ w: 2, h: 1, l: 2, scu: 4, maxBox: 4, access: ['rear'] }], offGrid: { spots: [2, 2, 2] } };
  const r3 = planRoute([{ id: 'a', scu: 10, from: P, to: D1 }, { id: 'b', scu: 2, from: D1, to: D2 }]);
  const [load, swap] = planLoading(r3, { a: { scu: 10, maxBox: 2 }, b: { scu: 2, maxBox: 2 } }, tiny, { boxes: BOX_FALLBACK });
  expect(load).toMatchObject({ fits: true, offGridScu: 6 });
  expect(load.boxes.map(b => `${b.scu}${b.offGrid ? ' off' : ''}`).sort()).toEqual(['2', '2', '2 off', '2 off', '2 off']);
  expect(swap).toMatchObject({ fits: true, offGridScu: 0 }); // a left at D1; b fits the grid again
  const [over] = planLoading(planRoute([{ id: 'a', scu: 12, from: P, to: D1 }]), { a: { scu: 12, maxBox: 2 } }, tiny, { boxes: BOX_FALLBACK });
  expect(over).toMatchObject({ fits: false, missingScu: 2, offGridScu: 6 });
  // Mixed spots: a 32 SCU spot takes the 32 box, and a 16 SCU spot takes 8 + 4 + 4 when the grid is full.
  const c2ish = { grids: [{ w: 2, h: 1, l: 2, scu: 4, maxBox: 4, access: ['rear'] }], offGrid: { spots: offGridSpots({ 32: 1, 16: 1 }) } };
  const [mixed] = planLoading(planRoute([{ id: 'a', scu: 52, from: P, to: D1 }]), { a: { scu: 52, maxBox: 32 } }, c2ish, { boxes: BOX_FALLBACK });
  expect(mixed).toMatchObject({ fits: true, offGridScu: 48 });
  expect(mixed.boxes.filter(b => b.offGrid).map(b => `${b.scu}@${b.spot}`).sort()).toEqual(['16@1', '32@0']);
  expect(offGridSpots({ 32: 2, 4: 1, 3: 5 })).toEqual([32, 32, 4]); // only real box sizes
  expect(offGridSpots({ scu: 10, maxBox: 4 })).toEqual([4, 4, 2]); // the older { scu, maxBox } form
  expect(gridAccess({ external: false }, '')).toEqual(['rear']);
  expect(gridAccess({ external: false }, 'front, rear,bogus')).toEqual(['front', 'rear']);
});

const wiki = {
  places: [
    { id: 'pt', name: 'Port Tressler', type: 'Station', system: 'stanton', x: 1e9, y: 0, z: 0 },
    { id: 'rs', name: 'Ruin Station', type: 'Station', system: 'pyro', x: 5e9, y: 0, z: 0 },
    { id: 'eh', name: 'Everus Harbor', type: 'Station', system: 'stanton', x: 2e9, y: 0, z: 0 },
  ],
  ships: [{ name: 'Raft', slug: 'argo-raft', capacity: 192, grids: [{ w: 8, h: 2, l: 12, scu: 192, maxBox: 16, external: true }] }],
  commodities: ['Scrap', 'Hydrogen Fuel', 'Construction Materials'], boxes: BOX_FALLBACK, errors: [],
};

test('plan: jobs keyed by contract and objective, with fixes, done marks and hidden contracts', () => {
  const ms = parseMissions(LOG);
  const plan = buildHaulPlan({ missions: ms, wiki, resolveAll: null });
  const ids = Object.keys(plan.jobs);
  expect(ids.every(id => id.startsWith(A + '/') || id.startsWith(B + '/'))).toBe(true);
  const scrap = Object.entries(plan.jobs).find(([, j]) => j.cargo === 'Scrap' && j.mission === A);
  expect(scrap[1]).toMatchObject({ scu: 49, to: 'Port Tressler', pickedUp: true });
  expect(Object.values(plan.jobs).filter(j => j.mission === B).map(j => j.scu).sort()).toEqual([288, 96].sort());
  // Ruin Station is in another system: a jump, and its text name resolves without a marker match.
  expect(plan.stops.map(s => s.place.name)).toEqual(expect.arrayContaining(['Port Tressler', 'Ruin Station above Pyro VI']));
  const fixed = buildHaulPlan({ missions: ms, wiki, resolveAll: null, overrides: {
    ship: 'argo-raft', hidden: [B], done: [], amounts: { [scrap[0]]: { scu: 12 } },
    manual: [{ id: 'm1', title: 'Mine', cargo: 'Scrap', scu: 4, from: 'Everus Harbor', to: 'Port Tressler' }] } });
  expect(fixed.contracts.map(c => c.id)).toEqual([A]);
  expect(fixed.jobs[scrap[0]].scu).toBe(12);
  expect(fixed.capacity).toBe(192);
  expect(fixed.ship.grids[0].access).toEqual(['front', 'rear', 'left', 'right', 'top']); // external grid default
  const chosen = buildHaulPlan({ missions: ms, wiki, resolveAll: null, overrides: { ship: 'argo-raft', access: { 'argo-raft': ['front,rear'] } } });
  expect(chosen.ship.grids[0].access).toEqual(['front', 'rear']);
  // The Raft's grid is external, so it cannot be overloaded; marked as an enclosed hold, it can.
  const offGrid = { 'argo-raft': { 4: 2 } };
  const external = buildHaulPlan({ missions: ms, wiki, resolveAll: null, overrides: { ship: 'argo-raft', offGrid } });
  expect(external).toMatchObject({ capacity: 192, ship: { offGrid: null, overloadable: false } });
  const overloaded = buildHaulPlan({ missions: ms, wiki, resolveAll: null, overrides: { ship: 'argo-raft', offGrid, access: { 'argo-raft': ['rear'] } } });
  expect(overloaded.capacity).toBe(200);
  expect(overloaded.ship.offGrid).toEqual({ spots: [4, 4], scu: 8 });
  expect(fixed.stops.map(s => s.place.name)).toEqual(['Everus Harbor', 'Port Tressler']);
  expect(fixed.loading[0].loaded.length).toBe(1);
  const done = buildHaulPlan({ missions: ms, wiki, resolveAll: null, overrides: { hidden: [B], done: [scrap[0]] } });
  expect(done.stops).toEqual([]);
  expect(done.jobs[scrap[0]].done).toBe(true);
});

// OCR lines as the OCR reports them (from a real 1920x1080 mobiGlas screenshot, with its misreads).
const OCR = [
  { text: 'Rookie Hauler Needed for Direct Small', x: 697, y: 198, w: 435, h: 29 },
  { text: 'Shipment', x: 698, y: 238, w: 108, h: 33 },
  { text: 'handle containers up to 32 SCU in size.', x: 700, y: 471, w: 254, h: 15 },
  { text: 'PRIMARY OBJECTIVES', x: 1240, y: 312, w: 262, h: 18 },
  { text: 'O Deliver 0/21 SCU of Construction Materials to Everus', x: 1238, y: 352, w: 448, h: 16 },
  { text: 'Harbor above Hurston.', x: 1264, y: 372, w: 180, h: 14 },
  { text: 'o Collect Construction Materials from HOPC-', x: 1268, y: 398, w: 358, h: 16 },
  { text: 'Farnesway.', x: 1290, y: 419, w: 90, h: 16 },
  { text: 'HAULING - PLANETARY', x: 233, y: 496, w: 228, h: 17 },
  { text: 'Red Wind Linehaul', x: 1608, y: 240, w: 137, h: 14 },
];

test('loading: cargo already on board takes its room from the start, where the previous plan put it', () => {
  const raft = { name: 'Raft', capacity: 192, grids: [{ w: 8, h: 2, l: 12, scu: 192, maxBox: 16, access: ['rear'] }] };
  const P = place('P', 0), D1 = place('D1', 10 * km), D2 = place('D2', 20 * km);
  // 'held' was picked up before the route (no pickup): 96 SCU for the far stop, already in the hold.
  const jobs = [{ id: 'held', scu: 96, from: null, to: D2 }, { id: 'new', scu: 96, from: P, to: D1 }];
  const route = planRoute(jobs, { capacity: 192 });
  const info = { held: { scu: 96, maxBox: 16 }, new: { scu: 96, maxBox: 16 } };
  const loading = planLoading(route, info, raft, { boxes: BOX_FALLBACK });
  const at = route.stops.findIndex(s => s.load.includes('new'));
  expect(loading[at]).toMatchObject({ fits: true, missingScu: 0 });
  const held = loading[at].boxes.filter(b => b.job === 'held'), fresh = loading[at].boxes.filter(b => b.job === 'new');
  expect(held.map(b => b.scu)).toEqual([16, 16, 16, 16, 16, 16]);
  expect(loading[at].loaded.length).toBe(fresh.length); // only the new boxes are loaded here
  // The held cargo goes to the later stop, so it is deepest; the new boxes are not placed on top of it.
  expect(Math.max(...held.map(b => b.z + b.l))).toBeLessThanOrEqual(Math.min(...fresh.map(b => b.z)));
  // Unloading lists the boxes that come off.
  const drop = route.stops.findIndex(s => s.unload.includes('held'));
  expect(loading[drop].unloaded.map(b => b.job)).toEqual(['held', 'held', 'held', 'held', 'held', 'held']);
  // Where the previous plan put the cargo is kept (here: against the door instead).
  const aboard = { held: [0, 2, 4, 6].flatMap(x => [{ job: 'held', scu: 16, grid: 0, x, y: 0, z: 8, w: 2, h: 2, l: 4 }]).concat(
    [0, 4].map(x => ({ job: 'held', scu: 16, grid: 0, x, y: 0, z: 4, w: 2, h: 2, l: 4 }))) };
  const kept = planLoading(route, info, raft, { boxes: BOX_FALLBACK, aboard })[at];
  expect(kept.boxes.filter(b => b.job === 'held').map(b => `${b.x},${b.z}`).sort()).toEqual(['0,4', '0,8', '2,8', '4,4', '4,8', '6,8']);
  expect(kept.boxes.filter(b => b.job === 'new').reduce((t, b) => t + b.scu, 0)).toBe(96);
  // A different amount than before: placed anew.
  const moved = planLoading(route, { ...info, held: { scu: 80, maxBox: 16 } }, raft, { boxes: BOX_FALLBACK, aboard })[at];
  expect(moved.boxes.filter(b => b.job === 'held').some(b => b.z === 8)).toBe(false);
});

test('scanned deliveries: a completed drop-off keeps its own line, so the rest go to the right places', () => {
  const P = '2625c042-79db-4eee-b63b-8b02389fd6fb', M = '4f48d08d-9af4-4acb-9aff-798cdc9ac0f8';
  const ob = (id, more = {}) => ({ id, ...objectiveInfo(id), pos: null, state: 'pending', done: null, total: null, cargo: null, unit: null, place: null, ...more });
  const objectives = Object.fromEntries([
    ob(`pickup_${P}_0`, { state: 'complete' }), ob(`pickup_${P}_1`, { state: 'complete' }), ob(`pickup_${P}_2`, { state: 'complete' }),
    ob(`dropoff_${P}_0`, { state: 'complete' }), ob(`dropoff_${P}_1`), ob(`dropoff_${P}_2`)].map(o => [o.id, o]));
  const missions = { [M]: { id: M, title: 'Junior Rank - Small Cargo Haul', contract: 'HaulCargo', generator: 'x', state: 'active', objectives } };
  // The mobiGlas lists the drop-offs in objective order; the second name is misread.
  const scans = { [M]: { deliveries: [
    { done: 0, total: 3, unit: 'SCU', cargo: 'Stims', to: 'High Course Station' },
    { done: 0, total: 2, unit: 'SCU', cargo: 'Stims', to: 'Fai&lful Dream Station' },
    { done: 0, total: 4, unit: 'SCU', cargo: 'Stims', to: 'Melodic Fields Station' }] } };
  const plan = buildHaulPlan({ missions, wiki, resolveAll: null, scans });
  expect(Object.values(plan.jobs).map(j => [j.to, j.scu])).toEqual([['Fai&lful Dream Station', 2], ['Melodic Fields Station', 4]]);
});

test('mobiGlas scan: wrapped objectives, fuzzy names, and the contract it belongs to', () => {
  expect(objectiveTexts(OCR).map(o => o.text)).toEqual([
    'Deliver 0/21 SCU of Construction Materials to Everus Harbor above Hurston.', 'Collect Construction Materials from HOPC-Farnesway.']);
  const places = [...wiki.places, { id: 'hd', name: 'HDPC-Farnesway', type: 'Outpost', system: 'stanton', x: 0, y: 0, z: 0 }];
  const scan = parseScan(OCR, { places, commodities: wiki.commodities });
  expect(scan.title).toBe('Rookie Hauler Needed for Direct Small Shipment');
  expect(scan.maxBox).toBe(32);
  expect(scan.deliveries).toEqual([expect.objectContaining({ done: 0, total: 21, cargo: 'Construction Materials', to: 'Everus Harbor', from: 'HDPC-Farnesway', toKnown: true })]);
  const pick = attachScan(scan, [
    { id: 'x', title: 'Rookie Rank - Direct Medium Cargo Haul', drops: ['Port Tressler'], count: 2 },
    { id: 'y', title: null, drops: ['Everus Harbor'], count: 1 },
  ]);
  expect(pick.id).toBe('y');
  expect(attachScan(scan, [{ id: 'x', title: 'Other', drops: ['Port Tressler'], count: 2 }])).toBeNull();
});

test('MFD pages: stops with bezel labels, the cargo hold, and an empty state', () => {
  const ms = parseMissions(LOG);
  const plan = buildHaulPlan({ missions: ms, wiki, resolveAll: null, overrides: { ship: 'argo-raft', hidden: [B],
    manual: [{ id: 'm1', title: 'Mine', cargo: 'Scrap', scu: 40, from: 'Everus Harbor', to: 'Port Tressler' }] } });
  const markers = [{ token: 'button1', spot: 'Top 1' }, { token: 'button7', spot: 'Gain up' }];
  const labels = { button1: 'NEXT ▸', button7: 'SCAN', button3: 'DONE' };
  const html = buildHaulingPage({ plan, view: { page: 'stops', stop: 0, layer: 0 }, labels, markers, title: 'MFD LEFT' });
  expect(html).toContain('Everus Harbor');
  expect(html).toMatch(/\d+ contracts · /);
  expect(html).not.toContain(`>${plan.contracts.length} contracts`); // the manual contract counts too
  expect(html).toContain('▲ 40 SCU</span> Scrap → Port Tressler');
  expect(html).toMatch(/class="bz top"[^>]*>NEXT ▸</);
  expect(html).toMatch(/bottom:\d+px;left:\d+px[^>]*>▲ SCAN</);
  expect(html).toContain('b3: DONE'); // a button with no marked spot is listed in the footer
  const cargo = buildHaulingPage({ plan, view: { page: 'cargo', stop: 0, layer: 0 }, markers: [] });
  expect(cargo).toContain('Load at Everus Harbor');
  expect(cargo).toContain('Scrap (SCR) → stop 2: 2×16, 1×8');
  const mine = Object.values(plan.jobs).find(j => j.manual === 'm1').tag;
  expect(cargo).toContain(`>2${mine}<i>SCR</i></div>`); // each box: drop-off stop and contract letter, and the cargo's short name
  expect(cargo).not.toContain('Unload first'); // nothing comes off at the first stop
  // Stop 2 unloads the Scrap: listed first with its boxes, and drawn dashed where it was.
  const drop = buildHaulingPage({ plan, view: { page: 'cargo', stop: 1, layer: 0 }, markers: [] });
  expect(drop).toMatch(/(Unload at|Unload, then load at) Port Tressler/);
  expect(drop).toContain('Unload first');
  expect(drop).toContain(`<span>▼${mine} SCR</span></div>`); // dashed boxes keep their letter
  // ... and are drawn after (over) the boxes in the hold, so cargo loaded into their spot does not hide them
  expect(drop.lastIndexOf('class="bx out"')).toBeGreaterThan(Math.max(drop.lastIndexOf('class="bx"'), drop.lastIndexOf('class="bx old"')));
  expect(drop).toMatch(/<span class="dn">▼ 40 SCU<\/span> Scrap \(SCR\): 2×16, 1×8</); // boxes from stop 1
  expect(drop).toMatch(/<span class="dn">▼ 49 SCU<\/span> Scrap \(SCR\): 3×16, 1×1</); // on board before the route: in the hold too
  expect(drop.match(/class="bx out"/g)?.length).toBeGreaterThan(0);
  expect(drop).toContain('dashed = unload');
  // A box the elevator hands out but no grid takes is listed in red.
  const capped = buildHaulPlan({ missions: ms, wiki, resolveAll: null, overrides: { ship: 'argo-raft', hidden: [B],
    manual: [{ id: 'm1', title: 'Mine', cargo: 'Scrap', scu: 40, from: 'Everus Harbor', to: 'Port Tressler', maxBox: 32 }] } });
  const left = buildHaulingPage({ plan: capped, view: { page: 'cargo', stop: 0, layer: 0 }, markers: [] });
  expect(left).toContain('Scrap (SCR) → stop 2: 1×8, <span style="color:#ff8fab">1×32 no room</span>');
  expect(left).toContain('32 SCU DOES NOT FIT');
  const empty = buildHaulingPage({ plan: { ...plan, stops: [], contracts: [] }, markers: [] });
  expect(empty).toContain('No active hauling contracts');
  expect([fmtDist(null), fmtDist(12.4), fmtDist(4321), fmtDist(2.5e6)]).toEqual(['jump', '12 km', '4.3 Mm', '2.5 Gm']);
});

test('MFD buttons: only presses of the MFDs count, not the state reported when the reader starts', () => {
  const presses = [];
  const parse = makeHidParser({ 'mfd-l': '4098:bee1' }, (dev, b) => presses.push(`${dev} ${b}`));
  parse(JSON.stringify({ t: 'devices', list: [{ i: 1, vid: '4098', pid: 'bee1' }, { i: 2, vid: '4098', pid: 'bea8' }] }), 1000);
  parse(JSON.stringify({ t: 's', i: 1, b: [5] }), 1200); // state on open
  parse(JSON.stringify({ t: 's', i: 1, b: [5, 7] }), 3000);
  parse(JSON.stringify({ t: 's', i: 1, b: [] }), 3100);
  parse(JSON.stringify({ t: 's', i: 2, b: [1] }), 3200); // not an MFD
  parse(JSON.stringify({ t: 'devices', list: [{ i: 3, vid: '4098', pid: 'bee1' }] }), 4000);
  parse(JSON.stringify({ t: 's', i: 3, b: [2] }), 9000); // a quiet interface's first report is a press
  parse('not json', 9100);
  expect(presses).toEqual(['mfd-l button7', 'mfd-l button2']);
});

test('hidden planner: a blank MFD with only the buttons that show it again', async () => {
  const { buildBlankPage } = await import('../src/page.mjs');
  const { MARKERS, DEVS } = await import('../src/hauling.mjs');
  const html = buildBlankPage({ labels: { button1: 'HAULING', button20: 'SCAN' }, markers: MARKERS, spacing: 0.15 });
  expect(html).toMatch(/class="bz lft" style="top:20\.00%">HAULING/); // Left 1
  expect(html).toMatch(/class="bz bot" style="left:80\.00%">SCAN/); // Bottom 5
  expect(html).not.toContain('No active hauling');
  expect(Object.keys(DEVS)).toEqual(['mfd-l', 'mfd-r']);
});

test('rocker labels: the up end is the upper label in every corner', async () => {
  const { buildBlankPage } = await import('../src/page.mjs');
  const { MARKERS } = await import('../src/hauling.mjs');
  // Gain (bottom left): button10 up, button11 down. Day/night (top left): button43 up, button44 down.
  const html = buildBlankPage({ labels: { button10: 'LAYER ▲', button11: 'LAYER ▼', button43: 'UP', button44: 'DOWN' }, markers: MARKERS });
  const at = text => +new RegExp(`(top|bottom):(\\d+)px;[^>]*>[^<]*${text}<`).exec(html)[2];
  expect(at('LAYER ▲')).toBeGreaterThan(at('LAYER ▼')); // bottom corner: further from the bottom = higher
  expect(at('UP')).toBeLessThan(at('DOWN')); // top corner: nearer the top = higher
});

test('Show / hide hauling switches both MFDs, following the one pressed (chart = hidden)', () => {
  const both = { 'mfd-l': { page: 'chart', last: 'cargo', stop: 2 }, 'mfd-r': { page: 'chart', last: 'stops' } };
  const on = toggleViews(both, 'mfd-r');
  expect(on['mfd-l']).toMatchObject({ page: 'cargo', stop: 2 });
  expect(on['mfd-r'].page).toBe('stops');
  const off = toggleViews(on, 'mfd-l');
  expect(off['mfd-l']).toMatchObject({ page: 'chart', last: 'cargo' });
  expect(off['mfd-r']).toMatchObject({ page: 'chart', last: 'stops' });
  // one already on hauling (chosen in the window): pressing on the other turns hauling on for both
  const mixed = toggleViews({ 'mfd-l': { page: 'stops' }, 'mfd-r': { page: 'chart' } }, 'mfd-r');
  expect([mixed['mfd-l'].page, mixed['mfd-r'].page]).toEqual(['stops', 'stops']);
});

test('several pickups for one drop-off: a lot per pickup, all routed before the drop-off, and each contract lettered', () => {
  const P = '4bc77001-7622-4981-b295-6af74c18ad00', M = '70cd551a-85ed-4849-b49c-4643c4f9ad6b';
  const ob = (id, more = {}) => ({ id, ...objectiveInfo(id), pos: null, state: 'pending', done: null, total: null, cargo: null, unit: null, place: null, ...more });
  const mission = (p0 = {}, drop = {}) => ({ [M]: { id: M, title: 'Rookie Rank - Extra Small Cargo Haul', contract: 'HaulCargo', generator: 'x', state: 'active', objectives: {
    [`pickup_${P}_0`]: ob(`pickup_${P}_0`, p0), [`pickup_${P}_1`]: ob(`pickup_${P}_1`),
    [`dropoff_${P}_0`]: ob(`dropoff_${P}_0`, { done: 0, total: 7, cargo: 'Waste', unit: 'SCU', place: 'Everus Harbor', ...drop }) } } });
  const w = { ...wiki, places: [...wiki.places,
    { id: 'l5', name: 'HUR-L5 High Course Station', type: 'Station', system: 'stanton', x: 2.4e9, y: 0, z: 0 },
    { id: 'l1', name: 'HUR-L1 Green Glade Station', type: 'Station', system: 'stanton', x: 2.2e9, y: 0, z: 0 }] };
  const scans = { [M]: { deliveries: [{ done: 0, total: 7, unit: 'SCU', cargo: 'Waste', to: 'Everus Harbor' }],
    collects: [{ cargo: 'Waste', from: 'HUR-L5 High Course Station' }, { cargo: 'Waste', from: 'HUR-L1 Green Glade Station' }] } };
  const plan = buildHaulPlan({ missions: mission(), wiki: w, resolveAll: null, scans });
  const lots = Object.values(plan.jobs);
  expect(lots.map(j => [j.from, j.scu, j.estimated, j.tag])).toEqual([
    ['HUR-L5 High Course Station', 4, true, 'A'], ['HUR-L1 Green Glade Station', 3, true, 'A']]);
  // On a line L5 (2.4) – L1 (2.2) – Everus Harbor (2.0): both pickups, then the drop-off.
  expect(plan.stops.map(s => s.place.name)).toEqual(['HUR-L5 High Course Station', 'HUR-L1 Green Glade Station', 'Everus Harbor']);
  expect(plan.stops[2].unload.length).toBe(2);
  // First pickup done and 4 SCU delivered: only the second lot is left.
  const later = buildHaulPlan({ missions: mission({ state: 'complete' }, { done: 4 }), wiki: w, resolveAll: null, scans });
  expect(Object.values(later.jobs).map(j => [j.from, j.scu])).toEqual([['HUR-L1 Green Glade Station', 3]]);
  // A lot's SCU fixed in the window replaces the guess.
  const id = Object.keys(plan.jobs)[0];
  const fixed = buildHaulPlan({ missions: mission(), wiki: w, resolveAll: null, scans, overrides: { amounts: { [id]: { scu: 5 } } } });
  expect(fixed.jobs[id]).toMatchObject({ scu: 5, estimated: false });
  const html = buildHaulingPage({ plan });
  expect(html).toContain('<span class="tg">A</span>');
  expect(html).toContain('~4 SCU');
  expect(contractStops(plan)).toBe('A 1→2→3');
});

test('route: with too many stops to try every order, moving stops still finds a short route', () => {
  const pts = Array.from({ length: 14 }, (_, i) => place('p' + i, Math.round(Math.sin(i * 7.3) * 900 + 1000) * km));
  const jobs = Array.from({ length: 7 }, (_, i) => ({ id: 'J' + i, scu: 1, from: pts[2 * i], to: pts[2 * i + 1] }));
  const exact = planRoute(jobs);
  const cut = planRoute(jobs, { maxNodes: 30 });
  expect(exact.exact).toBe(true);
  expect(cut.exact).toBe(false);
  expect(cut.totalKm).toBeLessThanOrEqual(exact.totalKm * 1.15);
  const order = cut.stops.flatMap(s => [...s.load.map(id => '+' + id), ...s.unload.map(id => '-' + id)]);
  for (const j of jobs) expect(order.indexOf('+' + j.id)).toBeLessThan(order.indexOf('-' + j.id));
});

test('cargo codes: short names for the boxes, never the same for two cargos', () => {
  expect(['Silicon', 'Processed Food', 'Pressurized Ice', 'Recycled Material Composite', '', null].map(cargoCode)).toEqual(['SIL', 'PFO', 'PIC', 'RMC', '?', '?']);
  const plan = { jobs: { a: { cargo: 'Silicon' }, b: { cargo: 'Silicon Carbide Ore' }, c: { cargo: 'Sil' } } };
  expect(cargoCodes(plan)).toEqual({ Sil: 'SIL', Silicon: 'SI2', 'Silicon Carbide Ore': 'SCO' });
});

test('loading: the same cargo for different stops is kept apart where the unloading order allows', () => {
  const touching = L => {
    const ov = (p, q, k, s) => p[k] < q[k] + q[s] && q[k] < p[k] + p[s], adj = (p, q, k, s) => p[k] + p[s] === q[k] || q[k] + q[s] === p[k];
    const touch = (p, q) => p.grid === q.grid && ((adj(p, q, 'x', 'w') && ov(p, q, 'y', 'h') && ov(p, q, 'z', 'l'))
      || (adj(p, q, 'y', 'h') && ov(p, q, 'x', 'w') && ov(p, q, 'z', 'l')) || (adj(p, q, 'z', 'l') && ov(p, q, 'x', 'w') && ov(p, q, 'y', 'h')));
    const stims = L.boxes.filter(b => b.job !== 'd');
    return stims.flatMap(p => stims.filter(q => p.id < q.id && p.dropStop !== q.dropStop && touch(p, q))).length;
  };
  // Stims for three stops and Waste, loaded together on a Raft-sized grid with a rear door.
  const route = { stops: [{ load: ['a', 'b', 'c', 'd'], unload: [] }, { load: [], unload: ['a'] }, { load: [], unload: ['b', 'd'] }, { load: [], unload: ['c'] }] };
  const ship = { grids: [{ w: 8, h: 2, l: 12, scu: 192, maxBox: 16, access: ['rear'] }] };
  const jobs = named => Object.fromEntries([['a', 8, 'Stims'], ['b', 7, 'Stims'], ['c', 8, 'Stims'], ['d', 12, 'Waste']]
    .map(([id, scu, cargo]) => [id, { scu, maxBox: 4, cargo: named ? cargo : null }]));
  const [apart] = planLoading(route, jobs(true), ship, { boxes: BOX_FALLBACK });
  const [plain] = planLoading(route, jobs(false), ship, { boxes: BOX_FALLBACK }); // no cargo names: nothing to keep apart
  expect(apart.fits).toBe(true);
  expect(touching(apart)).toBeLessThan(touching(plain));
  // The unloading order still holds: a box for a later stop is never nearer the door than one for an earlier stop.
  for (const p of apart.boxes) for (const q of apart.boxes) if (p.dropStop > q.dropStop) expect(p.z).toBeLessThanOrEqual(q.z + q.l - 1);
});

test('ship fixes: the Zeus CL hold takes 8 boxes of 8 SCU, the rest of it only boxes up to 2 SCU', () => {
  const g = (w, h, l, scu, maxBox) => ({ w, h, l, scu, maxBox, external: false });
  const api = { name: 'Zeus Mk II CL', slug: 'rsi-zeus-cl', capacity: 128, grids: [g(5, 3, 8, 120, 16), g(2, 2, 1, 4, 4), g(2, 2, 1, 4, 4)] };
  const [zeus, other] = fixShips([api, { ...api, name: 'Other' }]);
  expect(zeus.grids.map(x => [x.w, x.h, x.l, x.scu, x.maxBox])).toEqual([[4, 2, 8, 64, 8], [2, 2, 1, 4, 4], [2, 2, 1, 4, 4], [5, 1, 8, 40, 2], [1, 2, 8, 16, 2]]);
  expect(zeus.grids.reduce((t, x) => t + x.scu, 0)).toBe(128);
  expect(other).toEqual({ ...api, name: 'Other' });
  // Once the API has other grids, they are used as they are.
  const changed = { ...api, grids: [g(4, 2, 8, 64, 8)] };
  expect(fixShips([changed])[0]).toEqual(changed);
  const route = { stops: [{ load: ['a', 'b'], unload: [] }, { load: [], unload: ['a', 'b'] }] };
  const load = (a, b) => planLoading(route, { a: { scu: a, maxBox: 8 }, b: { scu: b, maxBox: 2 } }, zeus, { boxes: BOX_FALLBACK })[0];
  expect(load(64, 64)).toMatchObject({ fits: true });
  expect(load(72, 0)).toMatchObject({ fits: false, missingScu: 8 });
});

test('plan: stations are shown by their full name, with the Lagrange designator the contract text left out', () => {
  const at = (name, x, type = 'Manmade_VisibleOnInteraction') => ({ id: name, name, type, system: 'Stanton', x, y: 0, z: 0 });
  const wiki = { places: [at('Everus Harbor', 0), at('HUR-L2 Faithful Dream Station', 1e9), at('HUR-L1 Green Glade Station', 2e9), at('HUR-L1 Green Glade Clinic', 2.1e9, 'Outpost')], ships: [], boxes: BOX_FALLBACK };
  const m = (id, to) => ({ id, title: id, cargo: 'Stims', scu: 8, from: 'Everus Harbor', to });
  const manual = [m('a', 'Fai&lful Dream Station'), m('b', 'Green Glade Station'), m('c', 'HUR-L1 Green Glade Station'), m('d', 'Green Glade Clinic'), m('e', 'Seraphim Station')];
  const plan = buildHaulPlan({ missions: {}, wiki, resolveAll: null, overrides: { manual } });
  expect(plan.stops.map(s => s.place.name).sort()).toEqual(['Everus Harbor', 'HUR-L1 Green Glade Clinic', 'HUR-L1 Green Glade Station', 'HUR-L2 Faithful Dream Station', 'Seraphim Station']);
  expect(Object.values(plan.jobs).map(j => j.to)).toEqual(['HUR-L2 Faithful Dream Station', 'HUR-L1 Green Glade Station', 'HUR-L1 Green Glade Station', 'HUR-L1 Green Glade Clinic', 'Seraphim Station']);
});
