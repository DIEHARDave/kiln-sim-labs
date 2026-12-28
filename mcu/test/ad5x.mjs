// SPDX-License-Identifier: GPL-3.0-or-later
// The AD5X from boot to a filament change, with Kiln's own IFS driver:
// npm run test:ad5x
//
// Copyright (C) 2026  Hunter Laux

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { startPrinter } from './ad5xprinter.mjs';

const p = await startPrinter();
const f = p.world.filament;
const near = (a, b, by, what) => assert.ok(Math.abs(a - b) <= by, `${what}: ${a}, expected ${b} +/- ${by}`);
async function run(line) {
  const t = p.now(), out = await p.gcode(line);
  assert.ok(!out.at(-1).startsWith('!!'), `${line}: ${out.at(-1)}`);
  console.log(`ok  ${line} (${(p.now() - t).toFixed(1)} s)`);
  return out;
}

assert.equal(p.look("printer.lookup_object('toolhead').get_extruder().nozzle_diameter"), 0.4, 'the nozzle, none asked for');
await run('G28');
near(p.world.position()[0], 220, 0.5, 'X after homing');
near(p.world.position()[1], 220, 0.5, 'Y after homing');
await run('G1 X110 Y110 Z5 F6000');
const z = (await run('PROBE')).join(' ').match(/z=(-?[\d.]+)/);
assert.ok(z, 'PROBE gives a height');
near(+z[1], 0, 0.4, 'the bed at its center');
await run('G1 Z20 F600');
await run('M109 S220');
near(p.world.temps().hotend, 220, 4, 'nozzle');
for (const slot of [1, 3]) {
  const before = [...f.printed];
  await run(`IFS_LOAD SLOT=${slot}`);
  assert.equal(f.inHead()?.slot, slot - 1, `slot ${slot} in the toolhead`);
  assert.ok(f.printed[slot - 1] > before[slot - 1], `slot ${slot} purged`);
}
await run('IFS_UNLOAD');
assert.equal(f.inHead(), null, 'nothing in the toolhead');
assert.deepEqual(p.world.collisions, [], 'no collisions');
const other = spawnSync(process.execPath, [...process.execArgv, new URL('ad5x-nozzle.mjs', import.meta.url).pathname], { stdio: 'inherit' });
assert.equal(other.status, 0, 'with another nozzle (ad5x-nozzle.mjs)');
console.log('all ok');
process.exit(0);
