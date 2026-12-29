// SPDX-License-Identifier: GPL-3.0-or-later
// The Sovol M1D from boot to a filament in its changer: homing, the gantry
// leveled on the bed probe, nozzles taken from their docks and put back, the
// feeder. npm run test:m1d, once py/m1d/stage_m1d.sh has made public/m1d/
// (without it there is nothing to run).

import assert from 'node:assert/strict';
import { staged, startPrinter } from './m1dprinter.mjs';

if (!staged()) {
  console.log('skipped: no public/m1d/ (py/m1d/stage_m1d.sh)');
  process.exit(0);
}
// (Node would print all of Pyodide with an uncaught error)
process.on('uncaughtException', (e) => { console.error(e.message); process.exit(1); });
const p = await startPrinter();
const near = (a, b, by, what) => assert.ok(Math.abs(a - b) <= by, `${what}: ${a}, expected ${b} +/- ${by}`);
async function run(line) {
  const t = p.now(), out = await p.gcode(line);
  assert.ok(!out.at(-1).startsWith('!!'), `${line}: ${out.at(-1)}`);
  console.log(`ok  ${line} (${(p.now() - t).toFixed(1)} s)`);
  return out;
}
const held = () => p.world.state().head;

/** A print that comes to T1 without its filament: it pauses, stays paused
 *  until the filament is there, and then goes on with T1 and T2 */
async function failedChange() {
  const state = () => p.look("printer.lookup_object('print_stats').get_status(printer.get_reactor().monotonic())['state']");
  const move = () => p.look("printer.lookup_object('gcode_move').get_status(0)");
  const until = async (want, what) => {
    for (const end = p.now() + 900; state() !== want; await p.wait(1)) assert.ok(p.now() < end, `${what}: ${state()}`);
  };
  await run('T2');
  p.world.set({ lane: 2 }); // (pushed to the feeder's gear by hand)
  await run('LOAD_FILAMENT TEMP=200');
  // (E in absolute mm, which the macros' own moves aren't)
  p.py.FS.mkdirTree('/home/sovol/printer_data/gcodes');
  p.py.FS.writeFile('/home/sovol/printer_data/gcodes/change.gcode', `START_PRINT EXTRUDER=200 TOOL=2
M104 T1 S200
G90
M82
G92 E0
G1 Z5 F600
G1 X100 Y100 F9000
T1
G1 X120 Y100 E1 F3000
G4 P20000
T2
G1 X100 Y100 E2 F3000
END_PRINT
`);
  await run('SDCARD_PRINT_FILE FILENAME=change.gcode');
  await until('paused', 'T1 without filament pauses the print');
  const refused = await p.gcode('RESUME');
  assert.match(refused.at(-1), /^!! .*No filament at T1/);
  await p.wait(5);
  assert.equal(state(), 'paused', 'still paused without the filament');
  p.world.set({ lane: 1 });
  await run('LOAD_FILAMENT TEMP=200');
  await run('RESUME');
  await until('printing', 'on with the print');
  await p.wait(5);
  assert.equal(held(), 1, 'T1 prints');
  const m = move();
  assert.equal(m.absolute_extrude, true, "the print's own E mode");
  near(m.gcode_position[2], 5, 0.001, "the print's height");
  near(m.gcode_position[3], 1, 0.001, "the print's E");
  near(p.look("printer.lookup_object('toolhead').get_position()")[0], 120 - 0.891, 0.01, "X with T1's offset");
  await until('complete', 'the print to its end');
  assert.equal(held(), 2, 'the next change works');
  console.log('ok  a change without filament pauses, and RESUME goes on');
  await run('T1');
}

await run('G28');
if (!p.look("printer.lookup_object('configfile').get_status(0)['config']['probe_eddy_current eddy'].get('calibrate')")) {
  // a backup from before the printer's first calibration: its first homing
  // calibrates the bed probe, and is there after a restart
  p.host.gcode('SAVE_CONFIG');
  await p.wait(20);
  console.log('ok  the bed probe calibrated');
  await run('G28');
}
near(p.world.gap(), 10, 0.6, 'the nozzle over the bed after homing');
// (newer firmware stops its camera's print monitor after every start and print)
if (p.look("printer.lookup_object('gcode_macro _SPAGHETTI_MONITOR_DISABLE', None) is not None")) await run('_SPAGHETTI_MONITOR_DISABLE');
await run('QUAD_GANTRY_LEVEL');
const { z, z1, z2, z3 } = p.world.pos;
near(Math.max(z, z1, z2, z3) - Math.min(z, z1, z2, z3), 0, 0.15, 'the gantry');
await run('M109 S200 T1');
near(p.world.temps().T1, 200, 4, 'nozzle T1');
for (const tool of [1, 2, 0, 1]) {
  await run(`T${tool}`);
  // (T0 is the other head: the changer keeps the nozzle it has)
  if (tool) {
    assert.equal(held(), tool, `T${tool} on the head`);
    assert.deepEqual(p.world.state().docked, [1, 2, 3, 4, 5, 6].map((n) => n !== tool), 'the docks');
  }
}
// (with Sovol's configuration the macros behind its screen's buttons, with
// the simulator's own, py/m1d/config, that one's)
const sovols = p.look("printer.lookup_object('gcode_macro _FLEXIBL_LOAD_FILAMENT', None) is not None");
if (sovols) await run('_AUX_PREHEAT N=1 T=200');
await run(sovols ? '_FLEXIBL_LOAD_FILAMENT' : 'LOAD_FILAMENT TEMP=200');
const inTube = p.world.state().lanes[0];
assert.ok(inTube > 1250, `T1's filament at the head: ${inTube} mm in`);
await run(sovols ? '_FLEXIBL_UNLOAD_FILAMENT' : 'UNLOAD_FILAMENT TEMP=200');
assert.ok(p.world.state().lanes[0] < 200, 'and back in the feeder');
if (!sovols) {
  await run('M141 S0'); // (there without the chamber's heater too)
  await failedChange();
}
await run('FIRMWARE_RESTART');
await p.wait(20);
assert.equal(held(), 1, 'the nozzle stays on through a restart');
await run('G28');
console.log('all ok');
process.exit(0);
