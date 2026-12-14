import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseTesseractTsv, ocrScreen, sessionType } from '../src/ocr.mjs';
import { parseScan } from '../src/scan.mjs';

// `tesseract big.png stdout --psm 11 tsv` of a 1920x1080 mobiGlas contract page enlarged 2.5x (4800x2700), by hand:
// the same text as the real Windows OCR lines in hauling.spec.js, with their misreads ("O Deliver", "HOPC-").
// Columns: level page block par line word left top width height conf text. Level 5 rows are words; the others are the
// page, blocks, paragraphs and lines, which carry no text. Wrapped objectives are lines 1 and 2 of one paragraph.
const ROWS = [
  [1, 1, 0, 0, 0, 0, 0, 0, 4800, 2700, -1, ''],
  [2, 1, 1, 0, 0, 0, 1743, 495, 1088, 73, -1, ''],
  [3, 1, 1, 1, 0, 0, 1743, 495, 1088, 73, -1, ''],
  [4, 1, 1, 1, 1, 0, 1743, 495, 1088, 73, -1, ''],
  [5, 1, 1, 1, 1, 1, 1743, 495, 183, 73, 91.2, 'Rookie'],
  [5, 1, 1, 1, 1, 2, 1948, 495, 183, 73, 93.5, 'Hauler'],
  [5, 1, 1, 1, 1, 3, 2153, 495, 183, 73, 96.1, 'Needed'],
  [5, 1, 1, 1, 1, 4, 2358, 513, 92, 55, 95.8, 'for'],
  [5, 1, 1, 1, 1, 5, 2472, 495, 183, 73, 93.0, 'Direct'],
  [5, 1, 1, 1, 1, 6, 2677, 495, 154, 73, 96.4, 'Small'],
  [4, 1, 1, 1, 2, 0, 1745, 595, 270, 83, -1, ''],
  [5, 1, 1, 1, 2, 1, 1745, 595, 270, 83, 92.7, 'Shipment'],
  [2, 1, 2, 0, 0, 0, 1750, 1178, 635, 38, -1, ''],
  [5, 1, 2, 1, 1, 1, 1750, 1187, 105, 29, 89.9, 'handle'],
  [5, 1, 2, 1, 1, 2, 1866, 1187, 174, 29, 91.3, 'containers'],
  [5, 1, 2, 1, 1, 3, 2051, 1187, 35, 29, 94.6, 'up'],
  [5, 1, 2, 1, 1, 4, 2097, 1187, 35, 29, 95.0, 'to'],
  [5, 1, 2, 1, 1, 5, 2143, 1178, 35, 38, 90.2, '32'],
  [5, 1, 2, 1, 1, 6, 2189, 1178, 52, 38, 93.3, 'SCU'],
  [5, 1, 2, 1, 1, 7, 2252, 1187, 35, 29, 96.0, 'in'],
  [5, 1, 2, 1, 1, 8, 2298, 1187, 87, 29, 88.7, 'size.'],
  [5, 1, 3, 1, 1, 1, 3100, 780, 264, 45, 95.5, 'PRIMARY'],
  [5, 1, 3, 1, 1, 2, 3378, 780, 377, 45, 94.9, 'OBJECTIVES'],
  [5, 1, 4, 1, 1, 1, 3095, 880, 22, 40, 61.0, 'O'],
  [5, 1, 4, 1, 1, 2, 3129, 880, 156, 40, 92.4, 'Deliver'],
  [5, 1, 4, 1, 1, 3, 3297, 880, 89, 40, 90.0, '0/21'],
  [5, 1, 4, 1, 1, 4, 3398, 880, 67, 40, 93.1, 'SCU'],
  [5, 1, 4, 1, 1, 5, 3477, 890, 45, 30, 96.3, 'of'],
  [5, 1, 4, 1, 1, 6, 3534, 880, 267, 40, 95.2, 'Construction'],
  [5, 1, 4, 1, 1, 7, 3813, 880, 200, 40, 94.4, 'Materials\u0007'], // a stray control character
  [5, 1, 4, 1, 1, 8, 4025, 890, 45, 30, 95.9, 'to'],
  [5, 1, 4, 1, 1, 9, 4082, 880, 133, 40, 91.6, 'Everus'],
  [4, 1, 4, 1, 2, 0, 3160, 930, 450, 35, -1, ''],
  [5, 1, 4, 1, 2, 1, 3160, 930, 135, 35, 93.8, 'Harbor'],
  [5, 1, 4, 1, 2, 2, 3306, 939, 113, 26, 96.2, 'above'],
  [5, 1, 4, 1, 2, 3, 3430, 930, 180, 35, 90.5, 'Hurston.'],
  [5, 1, 5, 1, 1, 1, 3170, 1005, 22, 30, 55.3, 'o'],
  [5, 1, 5, 1, 1, 2, 3204, 995, 154, 40, 92.0, 'Collect'],
  [5, 1, 5, 1, 1, 3, 3370, 995, 264, 40, 95.1, 'Construction'],
  [5, 1, 5, 1, 1, 4, 3646, 995, 198, 40, 94.7, 'Materials'],
  [5, 1, 5, 1, 1, 5, 3856, 1005, 88, 30, 96.0, 'from'],
  [5, 1, 5, 1, 1, 6, 3956, 995, 109, 40, 71.8, 'HOPC-'],
  [5, 1, 5, 1, 2, 1, 3225, 1048, 225, 40, 89.4, 'Farnesway.'],
  [5, 1, 6, 1, 1, 1, 583, 1240, 224, 43, 95.6, 'HAULING'],
  [5, 1, 6, 1, 1, 2, 820, 1240, 32, 43, 80.1, '-'],
  [5, 1, 6, 1, 1, 3, 865, 1240, 288, 43, 94.0, 'PLANETARY'],
  [5, 1, 7, 1, 1, 1, 4020, 600, 64, 35, 93.9, 'Red'],
  [5, 1, 7, 1, 1, 2, 4095, 600, 86, 35, 94.5, 'Wind'],
  [5, 1, 7, 1, 1, 3, 4192, 600, 171, 35, 92.2, 'Linehaul'],
  [5, 1, 8, 1, 1, 1, 2950, 300, 40, 40, 0, ' '], // an icon read as nothing: dropped
];
const HEADER = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext';
const TSV = [HEADER, ...ROWS.map(r => r.join('\t'))].join('\n') + '\n';

// The lines Windows OCR reported for the same screen (hauling.spec.js), in screen pixels.
const EXPECTED = [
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

const expectLines = (lines, expected) => {
  expect(lines.map(l => l.text)).toEqual(expected.map(l => l.text));
  lines.forEach((l, i) => {
    for (const k of ['x', 'y', 'w', 'h']) {
      expect(Number.isInteger(l[k])).toBe(true);
      expect(Math.abs(l[k] - expected[i][k]), `${l.text}: ${k}`).toBeLessThanOrEqual(1);
    }
  });
};

test('tesseract TSV: words grouped into lines, boxes united and scaled back to screen pixels', () => {
  const lines = parseTesseractTsv(TSV, 2.5);
  expectLines(lines, EXPECTED);
  expect(lines.some(l => /[\u0000-\u001f]/.test(l.text))).toBe(false);
  // Unscaled: the coordinates stay as they are. CRLF line ends are fine too.
  const raw = parseTesseractTsv(TSV.replace(/\n/g, '\r\n'));
  expect(raw[0]).toEqual({ text: 'Rookie Hauler Needed for Direct Small', x: 1743, y: 495, w: 1088, h: 73 });
  expect(parseTesseractTsv(HEADER + '\n')).toEqual([]);
  expect(() => parseTesseractTsv('Error opening data file eng.traineddata')).toThrow(/TSV/);
});

test('tesseract TSV → parseScan: the contract and its deliveries', () => {
  const places = [
    { id: 'pt', name: 'Port Tressler', type: 'Station', system: 'stanton', x: 1e9, y: 0, z: 0 },
    { id: 'eh', name: 'Everus Harbor', type: 'Station', system: 'stanton', x: 2e9, y: 0, z: 0 },
    { id: 'hd', name: 'HDPC-Farnesway', type: 'Outpost', system: 'stanton', x: 0, y: 0, z: 0 },
  ];
  const commodities = ['Scrap', 'Hydrogen Fuel', 'Construction Materials'];
  const scan = parseScan(parseTesseractTsv(TSV, 2.5), { places, commodities });
  expect(scan.title).toBe('Rookie Hauler Needed for Direct Small Shipment');
  expect(scan.maxBox).toBe(32);
  expect(scan.deliveries).toEqual([expect.objectContaining({
    done: 0, total: 21, unit: 'SCU', cargo: 'Construction Materials', to: 'Everus Harbor', toKnown: true, from: 'HDPC-Farnesway' })]);
  expect(scan.collects).toEqual([expect.objectContaining({ cargo: 'Construction Materials', from: 'HDPC-Farnesway' })]);
});

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ocr-test-'));
const script = (dir, name, body) => { const f = path.join(dir, name); fs.writeFileSync(f, `#!/bin/sh\n${body}\n`); fs.chmodSync(f, 0o755); return f; };

test('missing tools: the error names the packages to install', async () => {
  const empty = tmpDir();
  try {
    await expect(ocrScreen({ env: { PATH: empty, DISPLAY: ':0' } })).rejects.toThrow(/tesseract-ocr/);
    // Tesseract alone is not enough without an image: a screenshot tool is needed too.
    script(empty, 'tesseract', 'exit 1');
    await expect(ocrScreen({ env: { PATH: empty, XDG_SESSION_TYPE: 'x11', DISPLAY: ':0' } })).rejects.toThrow(/No screenshot tool.*maim/);
    await expect(ocrScreen({ env: { PATH: empty, XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0' } })).rejects.toThrow(/No screenshot tool.*grim/);
    await expect(ocrScreen({ image: path.join(empty, 'nope.png'), env: { PATH: empty } })).rejects.toThrow(/Image not found/);
  } finally { fs.rmSync(empty, { recursive: true, force: true }); }
  expect(sessionType({ XDG_SESSION_TYPE: 'wayland' })).toBe('wayland');
  expect(sessionType({ WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' })).toBe('wayland');
  expect(sessionType({ XDG_SESSION_TYPE: 'x11', WAYLAND_DISPLAY: 'wayland-0' })).toBe('x11');
  expect(sessionType({ DISPLAY: ':0' })).toBe('x11');
  expect(sessionType({})).toBe(null);
});

test('ocrScreen: screenshot, enlarge and tesseract run with the right arguments (stand-in tools)', async () => {
  const dir = tmpDir();
  try {
    const tsv = path.join(dir, 'out.tsv'), log = path.join(dir, 'calls.log');
    fs.writeFileSync(tsv, TSV);
    // Stand-ins: maim writes a "screenshot", magick copies its input to its last argument, tesseract prints the TSV.
    script(dir, 'maim', `echo "maim $*" >> '${log}'; for a; do last="$a"; done; echo png > "$last"`);
    script(dir, 'magick', `echo "magick $*" >> '${log}'; for a; do last="$a"; done; /bin/cp "$1" "$last"`);
    script(dir, 'tesseract', `echo "tesseract $*" >> '${log}'; [ -s "$1" ] || exit 2; /bin/cat '${tsv}'`);
    const lines = await ocrScreen({ env: { PATH: dir, XDG_SESSION_TYPE: 'x11', DISPLAY: ':0' } });
    expectLines(lines, EXPECTED);
    const calls = fs.readFileSync(log, 'utf8').trim().split('\n');
    expect(calls.map(c => c.split(' ')[0])).toEqual(['maim', 'magick', 'tesseract']);
    expect(calls[1]).toContain('-resize 250%');
    expect(calls[2]).toMatch(/big\.png stdout --psm 11 tsv$/);
    // The temporary screenshot folder is gone again.
    const shot = /^maim (\S+)$/.exec(calls[0])[1];
    expect(fs.existsSync(path.dirname(shot))).toBe(false);

    // An image file and no ImageMagick: tesseract reads it as it is, so its pixels are the screen pixels.
    fs.rmSync(path.join(dir, 'magick'));
    const small = ROWS.map(r => [...r.slice(0, 6), ...r.slice(6, 10).map(v => Math.round(v / 2.5)), ...r.slice(10)]);
    fs.writeFileSync(tsv, [HEADER, ...small.map(r => r.join('\t'))].join('\n'));
    const img = path.join(dir, 'shot.png');
    fs.writeFileSync(img, 'png');
    const plain = await ocrScreen({ image: img, env: { PATH: dir } });
    expect(plain.map(l => l.text)).toEqual(EXPECTED.map(l => l.text));
    expect(Math.abs(plain[4].x - 1238)).toBeLessThanOrEqual(1);
    expect(fs.readFileSync(log, 'utf8').trim().split('\n').at(-1)).toBe(`tesseract ${img} stdout --psm 11 tsv`);

    // A failing tesseract: its message comes through.
    script(dir, 'tesseract', `echo "Error opening data file eng.traineddata" >&2; exit 1`);
    await expect(ocrScreen({ image: img, env: { PATH: dir } })).rejects.toThrow(/tesseract: Error opening data file/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
