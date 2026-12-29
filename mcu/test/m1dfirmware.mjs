// SPDX-License-Identifier: GPL-3.0-or-later
// The Sovol M1D's firmware files on seven emulated boards (QEMU in wasm),
// with their klippy in lockstep and the printer around them: a check before
// anything is flashed. It runs G-code lines one after another, and exits
// with 1 at the first that goes wrong.
//
// usage: npm run m1d:firmware -- [DIR] [LINE...]
//   DIR:  what py/m1d/stage_firmware.sh made (default build/m1d-firmware)
//   LINE: G-code; ones that must fail start with ! ; "@wait 5": printer
//         seconds; @lane 1 out|in, @dock 1 out|in: a filament, a nozzle;
//         @board feed out|in: a board's cable; "@until complete": until
//         print_stats' state is that; "?gcode_move": an object's status.
//         Default: homing, the gantry leveled and T0 heated
//   FILES=<a.gcode>,...: files for the printer (SDCARD_PRINT_FILE FILENAME=)
//   QEMU=<qemu-system-arm.js>: default public/qemu/ (qemu/wasm/build.sh)
//   CONFIG=<folder>: another printer.cfg and its includes
//   VERBOSE=1: klippy's and the boards' logs too
//
// What it doesn't show: how a GD32 differs from the STM32 the boards are
// emulated as, the boot loaders and the flashing, the CAN bus's errors, and
// what the model doesn't know of the real printer.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPyodide } from 'pyodide';
import { setupKlippyHost } from '../../src/emu/klippyhost.js';
import { M1D_QEMU, M1dBoard, M1dBus, M1dQemuWorld } from '../../src/emu/m1dqemu.js';

const SIM = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const dir = args[0] && fs.existsSync(path.join(args[0], 'mcu.bin')) ? args.shift() : path.join(SIM, 'build/m1d-firmware');
const lines = args.length ? args : ['G28', 'QUAD_GANTRY_LEVEL', 'M109 S200', 'M104 S0'];
const js = path.resolve(process.env.QEMU ?? path.join(SIM, 'public/qemu/qemu-system-arm.js'));
const VERBOSE = !!process.env.VERBOSE;
for (const [f, how] of [[path.join(dir, 'mcu.bin'), 'py/m1d/stage_firmware.sh'], [js, 'qemu/wasm/build.sh']]) {
  if (!fs.existsSync(f)) { console.error(`no ${f}: ${how} makes it`); process.exit(2); }
}

const t0 = performance.now();
let boards = {};
const now = () => (boards.main ? boards.main.parkTime() / 1e9 : 0);
const say = (...a) => console.log(`[${((performance.now() - t0) / 1000).toFixed(0)} s, printer ${now().toFixed(1)} s]`, ...a);
const klog = []; // klippy's last lines, for when it goes wrong
const fail = (why) => { say(`FAILED: ${why}`); if (!VERBOSE) console.log(klog.join('\n')); process.exit(1); };

const factory = (await import(js)).default;
const wasm = await WebAssembly.compile(fs.readFileSync(js.replace(/\.js$/, '.wasm')));
for (const name of Object.keys(M1D_QEMU)) {
  boards[name] = await M1dBoard.boot({
    name, factory, firmware: fs.readFileSync(path.join(dir, `${name}.bin`)),
    instantiate: async (imports) => ({ module: wasm, instance: await WebAssembly.instantiate(wasm, imports) }),
    log: (s) => VERBOSE && say(`[${name}]`, s),
  });
}
const build = path.join(dir, 'BUILD.txt');
say('seven boards on', fs.existsSync(build) ? fs.readFileSync(build, 'utf8').trim() : dir);
const can = new M1dBus(Object.values(boards));
const world = new M1dQemuWorld({ boards, can });

const out = (s) => {
  if (s.startsWith('Stats')) return;
  klog.push(s);
  if (klog.length > 40) klog.shift();
  if (VERBOSE) say('[klippy]', s);
  if (/^(Config error|MCU error)/.test(s)) setTimeout(() => fail('klippy did not start'), 500);
};
const py = await loadPyodide({ stdout: out, stderr: out });
await py.loadPackage(['cffi', 'jinja2', 'numpy']);
py.unpackArchive(new Uint8Array(fs.readFileSync(path.join(dir, 'klippy.zip'))), 'zip', { extractDir: '/' });
const CONFIG = '/home/sovol/printer_data/config';
if (process.env.CONFIG) {
  for (const f of py.FS.readdir(CONFIG)) if (f.endsWith('.cfg')) py.FS.unlink(`${CONFIG}/${f}`);
  for (const f of fs.readdirSync(process.env.CONFIG)) if (f.endsWith('.cfg')) py.FS.writeFile(`${CONFIG}/${f}`, fs.readFileSync(path.join(process.env.CONFIG, f)));
}

py.FS.mkdirTree('/home/sovol/printer_data/gcodes');
for (const f of (process.env.FILES ?? '').split(',').filter(Boolean)) py.FS.writeFile(`/home/sovol/printer_data/gcodes/${path.basename(f)}`, fs.readFileSync(f));
const status = (o) => JSON.parse(py.runPython(`import json, sys
_p = sys.modules['klippy'].kiln_printer
json.dumps(_p.lookup_object(${JSON.stringify(o)}).get_status(_p.get_reactor().monotonic()), default=str)`));

let ready, pending = null;
const isReady = new Promise((r) => { ready = r; });
const host = await setupKlippyHost({
  py, files: {}, world, can, boards: Object.values(boards).map((board) => ({ board })),
  onResponse: (s) => {
    if (s.includes('Klipper state: Ready')) ready();
    if (s.includes('Klipper state: Shutdown') && !pending) fail('klippy shut down');
    if (!pending) return;
    pending.lines.push(s);
    if (s === 'ok' || s.startsWith('ok ') || s.startsWith('!!')) { const p = pending; pending = null; p.done(p.lines); }
  },
});
const gcode = (line) => new Promise((done) => { pending = { lines: [], done }; host.gcode(line); });
const wait = async (s) => { for (const end = now() + s; now() < end;) await new Promise((r) => setTimeout(r, 5)); };
const ended = (r) => fail(`klippy ended (${r})`);
host.run(`${CONFIG}/printer.cfg`).then(ended, ended);
const limit = setTimeout(() => fail('klippy is not ready'), 180000);
await isReady;
clearTimeout(limit);
say('klippy is ready');
await wait(1);

for (const line of lines) {
  const [what, n, how] = line.split(' ');
  if (what === '@wait') { await wait(+n); continue; }
  if (what === '@lane' || what === '@dock') { world.set({ [what.slice(1)]: +n, in: how !== 'out' }); await wait(1); continue; }
  if (what === '@until') {
    for (const end = now() + 3600; status('print_stats').state !== n; await wait(0.5)) {
      if (now() > end || status('print_stats').state === 'error') fail(`${line}: ${status('print_stats').state} ${status('print_stats').message}`);
    }
    say(`ok  ${line}`);
    continue;
  }
  if (what.startsWith('?')) { say(line, JSON.stringify(status(line.slice(1)))); continue; }
  if (what === '@board') { world.set({ board: n, in: how !== 'out' }); await wait(1); continue; }
  if (what.startsWith('@')) fail(`${what}?`);
  const bad = line.startsWith('!'), from = now();
  const said = await gcode(bad ? line.slice(1) : line);
  const wrong = said.at(-1).startsWith('!!') ? said.at(-1) : said.find((s) => s.includes('Unknown command'));
  if (!wrong === bad) fail(`${line}: ${wrong ?? 'it should have failed'}`);
  say(`ok  ${line} (${(now() - from).toFixed(1)} s)${bad ? `: ${wrong}` : ''}`);
}
say('all ok');
process.exit(0);
