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
import { startFirmware } from './m1dqemuprinter.mjs';

const SIM = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const dir = args[0] && fs.existsSync(path.join(args[0], 'mcu.bin')) ? args.shift() : path.join(SIM, 'build/m1d-firmware');
const lines = args.length ? args : ['G28', 'QUAD_GANTRY_LEVEL', 'M109 S200', 'M104 S0'];
const VERBOSE = !!process.env.VERBOSE;

const t0 = performance.now();
let p = null;
const say = (...a) => console.log(`[${((performance.now() - t0) / 1000).toFixed(0)} s, printer ${(p?.now() ?? 0).toFixed(1)} s]`, ...a);
const klog = []; // klippy's last lines, for when it goes wrong
const fail = (why) => { say(`FAILED: ${why}`); if (!VERBOSE) console.log(klog.join('\n')); process.exit(1); };

const build = path.join(dir, 'BUILD.txt');
say('seven boards on', fs.existsSync(build) ? fs.readFileSync(build, 'utf8').trim() : dir);
p = await startFirmware({
  dir, qemu: process.env.QEMU, config: process.env.CONFIG, files: (process.env.FILES ?? '').split(',').filter(Boolean),
  log: (s) => {
    if (VERBOSE) say(s);
    if (!s.startsWith('[klippy] ')) return;
    klog.push(s.slice(9));
    if (klog.length > 40) klog.shift();
  },
  onEnd: fail,
}).catch((e) => { console.error(e.message); process.exit(2); });
const { world, now, wait, gcode, status } = p;
say('klippy is ready');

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
