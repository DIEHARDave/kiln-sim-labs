// SPDX-License-Identifier: GPL-3.0-or-later
// How fast the Sovol M1D runs: its seven boards (public/m1d/,
// py/m1d/stage_m1d.sh) and its klippy in lockstep, idle and moving, as
// printer seconds per wall second. RE= filters klippy's log, V=1 shows
// its responses, LIMIT= is the most wall seconds.
// node --experimental-wasm-jspi mcu/test/m1dspeed.mjs
import fs from 'node:fs';
import path from 'node:path';
import { loadPyodide } from 'pyodide';
import { WasmBoard } from '../../src/emu/wasmboard.js';
import { CanBus } from '../../src/emu/canbus.js';
import { setupKlippyHost } from '../../src/emu/klippyhost.js';
const SIM = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const W = path.join(SIM, 'public/m1d');
const BOARDS = [['mcu', 'bridge', '21d37c023dda'], ['main', 'f407', '0d1445047cdd'], ['t0', 'f103', 'f65978b910d2'],
  ['flex', 'f103', '152c3e76629a'], ['nozzle', 'f103', '393a53a4cf57'], ['feed', 'f103', 'ceb4643d46c8'], ['chamber', 'f103', 'cf1a7b6fb14b']];
const T = Date.now(), wall = () => (Date.now() - T) / 1000;
const mods = {};
const boards = [];
for (const [name, kind, uuid] of BOARDS) {
  mods[kind] ??= await WebAssembly.compile(fs.readFileSync(path.join(W, `m1d-${kind}.wasm`)));
  const b = await WasmBoard.create({ name, uuid, module: mods[kind], factory: (await import(path.join(W, `m1d-${kind}.mjs`))).default,
    dict: JSON.parse(fs.readFileSync(path.join(W, `m1d-${kind}.dict`))), log: (s) => console.log(`[${name}] ${s}`) });
  for (let p = 0; p < 6 * 16; p++) b.setAnalog(p >> 4, p & 15, 0.9 * 65535);
  boards.push(b);
}
const can = new CanBus(boards);
const RE = new RegExp(process.env.RE || 'rror|xception|Traceback|File|hutdown|!!|kiln:');
const py = await loadPyodide({ stdout: (s) => { if (!s.startsWith('Stats') && RE.test(s)) console.log(`[k] ${s.slice(0, 300)}`); }, stderr: (s) => console.log(`[k!] ${s}`) });
await py.loadPackage(['cffi', 'jinja2', 'numpy']);
py.unpackArchive(new Uint8Array(fs.readFileSync(path.join(W, 'klippy.zip'))), 'zip', { extractDir: '/' });
let ready, pending = null;
const isReady = new Promise((r) => { ready = r; });
let events = 0;
const world = { update() { for (const b of boards) events += b.readEvents().length; } };
const host = await setupKlippyHost({ py, files: {}, world, can, boards: boards.map((board) => ({ board })),
  onResponse: (s) => {
    if (process.env.V) console.log('>', s);
    if (s.includes('Klipper state: Ready')) ready();
    if (/Shutdown|Config error|rror/.test(s)) console.log('>', s);
    if (pending && (s === 'ok' || s.startsWith('!!'))) { const p = pending; pending = null; p(s); }
  } });
const now = () => boards[0].parkTime() / 1e9;
const g = (l) => new Promise((r) => { pending = r; host.gcode(l); });
const exited = host.run('/home/sovol/printer_data/config/printer.cfg');
exited.then((r) => console.log('klippy exited', r), (e) => console.log('klippy failed', String(e).slice(0, 2000)));
setTimeout(() => { console.log('timeout', now()); process.exit(1); }, 1000 * (process.env.LIMIT || 240)).unref();
await isReady;
console.log(`ready: ${now().toFixed(1)} s printer time, ${wall().toFixed(1)} s wall`);
const wait = (t) => new Promise((r) => { const end = now() + t; const i = setInterval(() => { if (now() >= end) { clearInterval(i); r(); } }, 2); });
async function measure(what, fn) {
  const a = now(), w = wall(), f = can.frames, e = events, c = process.cpuUsage();
  await fn();
  const dt = now() - a, dw = wall() - w;
  console.log(`${what}: ${dt.toFixed(1)} s printer in ${dw.toFixed(1)} s wall = ${(dt / dw).toFixed(2)}x real time; ${Math.round((can.frames - f) / dt)} frames/s, ${Math.round((events - e) / dt)} pin events/s`);
}
await measure('idle', () => wait(20));
const steps = [
  ['X/Y zigzag 300 mm/s', Array.from({ length: 40 }, (_, i) => `G1 X${i & 1 ? 250 : 50} Y${i & 2 ? 250 : 50} F18000`)],
  ['short segments + E', Array.from({ length: 1500 }, (_, i) => `G1 X${(150 + 60 * Math.cos(i / 30)).toFixed(3)} Y${(150 + 60 * Math.sin(i / 30)).toFixed(3)} E${(i * 0.06).toFixed(4)} F12000`)],
  ['Z 40 mm', ['G1 Z40 F600', 'G1 Z10 F600']],
];
console.log(await g('SET_KINEMATIC_POSITION X=150 Y=150 Z=10'), await g('G90'), await g('M82'), await g('G92 E0'));
for (const [what, lines] of steps) await measure(what, async () => { for (const l of lines) { const r = await g(l); if (r !== 'ok') { console.log(l, r); break; } } await g('M400'); });
await measure('idle again', () => wait(10));
process.exit(0);
