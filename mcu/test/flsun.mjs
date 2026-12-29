// SPDX-License-Identifier: GPL-3.0-or-later
// The FLSun T1 and V400 from boot to a small print: npm run test:flsun
// (one of them: mcu/test/flsun.mjs flsunt1)

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { startPrinter } from './flsunprinter.mjs';
import { DELTAS } from '../../src/emu/deltaworld.js';

const which = process.argv[2];
if (!which) {
  for (const p of ['flsunt1', 'flsunv400']) {
    const r = spawnSync(process.execPath, [...process.execArgv, new URL(import.meta.url).pathname, p], { stdio: 'inherit' });
    assert.equal(r.status, 0, p);
  }
  console.log('all ok');
  process.exit(0);
}
const T1 = which === 'flsunt1';
const top = T1 ? 332 : 417;

// two squares, one on the other, away from the middle
const SQUARES = `M83
G90
${[0.2, 0.4].map((z) => `G1 X40 Y20 Z${z} F6000
${[[70, 20], [70, 50], [40, 50], [40, 20]].map(([x, y]) => `G1 X${x} Y${y} E1 F3000`).join('\n')}
G1 E-1 F2400
G1 E1 F2400`).join('\n')}
G1 Z30 F6000
`;

const lines = [];
const p = await startPrinter(which, {
  files: { 'squares.gcode': SQUARES }, log: (s) => process.env.V && console.log(s), onResponse: (s) => lines.push(s),
});
const near = (a, b, by, what) => assert.ok(Math.abs(a - b) <= by, `${what}: ${a}, expected ${b} +/- ${by}`);
async function run(line) {
  const t = p.now(), w = performance.now(), out = await p.gcode(line);
  assert.ok(!out.at(-1).startsWith('!!'), `${line}: ${out.at(-1)}`);
  console.log(`ok  ${line} (${(p.now() - t).toFixed(1)} s, in ${((performance.now() - w) / 1000).toFixed(1)})`);
  return out;
}
const at = (x, y, z, by = 0.02) => p.world.position().forEach((v, i) => near(v, [x, y, z][i], by, `${'XYZ'[i]} of the nozzle`));

await run('G28');
await run('M400');
at(0, 0, top);
await run('G1 X60 Y-40 Z30 F6000');
await run('M400');
at(60, -40, 30);
await run('G1 X0 Y0 F6000');
const z = (await run('PROBE')).join(' ').match(/z=(-?[\d.]+)/);
assert.ok(z, 'PROBE gives a height');
// (the bed's height, z_offset taken off: a step of homing and one of probing)
near(+z[1], 0, 0.03, 'the bed at its center');
// (its calculation runs in a child process on a real host: kiln_lockstep.py)
const cal = (await run('DELTA_CALIBRATE')).join(' ').match(/delta_radius: ([\d.]+)/);
assert.ok(cal, 'DELTA_CALIBRATE gives a radius');
near(+cal[1], DELTAS[which].radius, 0.05, 'the radius it finds');
await run('G28');

const temps = p.look("[printer.lookup_object(n).get_status(0)['temperature'] for n in ('extruder', 'heater_bed', 'temperature_sensor mcu_temp')]");
near(temps[0], 25, 1, 'the nozzle cold');
near(temps[1], 25, 1, 'the bed cold');
near(temps[2], 35, 1, "the chip's sensor");
await run('M190 S60');
await run('M109 S210');
near(p.world.temps().hotend, 210, 3, 'the nozzle');
near(p.world.temps().bed, 60, 3, 'the bed');

p.world.takePath();
await run('M23 squares.gcode');
await run('M24');
while (p.look("printer.lookup_object('print_stats').get_status(0)['state']") !== 'complete') await p.wait(1);
await p.wait(5); // (complete: the file read, its last moves still to go)
const path = p.world.takePath();
const laid = path.slice(1).map((b, i) => [path[i], b]).filter(([a, b]) => b[4] - a[4] > 0.01);
const xs = laid.flat().map((q) => q[1]), ys = laid.flat().map((q) => q[2]), zs = laid.flat().map((q) => q[3]);
const range = (v) => [Math.min(...v), Math.max(...v)];
for (const [v, [lo, hi], n] of [[xs, [40, 70], 'X'], [ys, [20, 50], 'Y'], [zs, [0.2, 0.4], 'Z']]) {
  near(range(v)[0], lo, 0.6, `the lines' least ${n}`);
  near(range(v)[1], hi, 0.6, `the lines' most ${n}`);
}
// 8 mm of filament and what pressure advance or a retraction pushes first
near(p.world.out, 8, 0.6, 'filament out');
console.log(`ok  the print: ${laid.length} pieces of line, ${p.world.out.toFixed(2)} mm of filament`);

// a reset of the board moves nothing
const before = p.world.position();
await p.restarted();
p.world.position().forEach((v, i) => near(v, before[i], 0.01, 'the nozzle after FIRMWARE_RESTART'));
await run('G28');
at(0, 0, top);

const seen = () => p.look("printer.lookup_object('filament_switch_sensor filament_sensor').get_status(0)['filament_detected']");
assert.equal(seen(), true, 'filament at its sensor');
p.world.set({ filament: false });
await p.wait(1);
assert.equal(seen(), false, 'and none');
assert.deepEqual(p.world.collisions, [], 'no collisions');
console.log(`${which}: ok`);
process.exit(0);
