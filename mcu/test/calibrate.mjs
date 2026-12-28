// SPDX-License-Identifier: GPL-3.0-or-later
// The Creator 5's calibrations on the simulated sensors (src/emu/c5sense.js):
// the alignment bowl, the motors' ripple, the input shaper; and what a
// dirty nozzle, a carriage put back wrong, loose belts or a plate left on
// do to them. usage: node --experimental-wasm-jspi mcu/test/calibrate.mjs [what ...]
//
// Copyright (C) 2026  Hunter Laux

import { startPrinter } from './c5printer.mjs';
import { BOWL, TOOL_DROP, TOOL_XY } from '../../src/emu/c5sense.js';

const PARTS = ['bowl', 'dirty', 'carriage', 'shaper', 'belts', 'ripple'];
const what = process.argv.slice(2);
if (!what.length) {
  // each in a process of its own: one Python to a process
  const { spawnSync } = await import('node:child_process');
  const bad = PARTS.filter((w) => spawnSync(process.execPath, [...process.execArgv, process.argv[1], w], { stdio: 'inherit' }).status);
  console.log(bad.length ? `failed: ${bad.join(', ')}` : 'all passed');
  process.exit(bad.length ? 1 : 0);
}
const wants = (w) => what.includes(w);
let fails = 0;
const check = (ok, name) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`); if (!ok) fails++; };

async function printer(faults) {
  const said = [];
  const p = await startPrinter({ faults, onResponse: (s) => said.push(s), log: (s) => { if (process.env.LOG && /rror|Traceback|File/.test(s)) console.log(s); } });
  return { p, said, g: async (line) => { const n = said.length; const r = await p.gcode(line); return [...new Set([...said.slice(n), ...r])]; } };
}

const errors = (r) => r.filter((l) => l.startsWith('!!'));
const near = (a, b, tol) => Math.abs(a - b) <= tol;
async function heights(g) {
  const z = [];
  for (let n = 0; n < 4; n++) {
    await g(`SELECT_TOOL T=${n}`);
    const r = (await g(`TOOL_ALIGN_HEIGHT TARGET=T${n}`)).join(' ');
    z.push(+(r.match(/nozzle ([\d.]+) below/) ?? [])[1]);
  }
  await g('UNSELECT_TOOL');
  return z;
}

if (wants('bowl')) {
  const { p, g } = await printer();
  await g('G28');
  const covered = errors(await g('TOOL_ALIGN_MEASURE TARGET=PROBE')).join(' ');
  check(/build plate still on/.test(covered), `the plate left on: the pin meets it and stops (${covered.slice(0, 90)})`);
  p.world.setPlate(false);
  await g('G28');
  const r = await g('TOOL_ALIGN_MEASURE TARGET=PROBE');
  check(!errors(r).length, `the pin on the bowl: ${r.at(-2)}`);
  const z = await heights(g);
  check(z.every((v, n) => near(v, TOOL_DROP[n], 0.05)), `the nozzle heights ${z.join(', ')} (${TOOL_DROP.join(', ')})`);
  for (let n = 0; n < 4; n++) { await g(`SELECT_TOOL T=${n}`); const e = errors(await g(`TOOL_ALIGN_MEASURE TARGET=T${n}`)); if (e.length) console.log(`     T${n}: ${e.join(' ')}`); }
  await g('UNSELECT_TOOL');
  const off = (await g('TOOL_ALIGN_RESULTS')).join('\n');
  for (let n = 1; n < 4; n++) {
    const m = off.match(new RegExp(`T${n} offset from T0: X ([-+.\\d]+) Y ([-+.\\d]+)`));
    check(m && near(+m[1], TOOL_XY[n][0], 0.03) && near(+m[2], TOOL_XY[n][1], 0.03), `T${n}'s X/Y ${m?.[1]}, ${m?.[2]} (${TOOL_XY[n].join(', ')})`);
  }
}
if (wants('dirty')) {
  const { p, g } = await printer({ dirty: [0, 0.3, 0, 0] });
  p.world.setPlate(false);
  await g('G28'); await g('TOOL_ALIGN_MEASURE TARGET=PROBE');
  const z = await heights(g);
  check(near(z[1] - TOOL_DROP[1], 0.3, 0.05) && near(z[0], TOOL_DROP[0], 0.05), `0.3 mm of filament on T1's tip: it reads ${z[1]}, the others right`);
}
if (wants('carriage')) {
  const { p, g } = await printer({ carriage: [0.3, -0.2] });
  p.world.setPlate(false);
  await g('G28');
  const r = (await g('TOOL_ALIGN_MEASURE TARGET=PROBE')).join('\n').match(/bowl center ([\d.]+), ([\d.]+)/);
  check(r && near(+r[1], BOWL.pin[0] - 0.3, 0.05) && near(+r[2], BOWL.pin[1] + 0.2, 0.05), `the carriage back 0.3, -0.2 mm off: the bowl reads at ${r?.[1]}, ${r?.[2]}`);
}
const shaper = async (g) => {
  const r = (await g('SHAPER_CALIBRATE')).join('\n');
  return ['x', 'y'].map((a) => +(r.match(new RegExp(`Recommended shaper_type_${a} = \\w+, shaper_freq_${a} = ([\\d.]+)`)) ?? [])[1]);
};
if (wants('shaper')) {
  const { g } = await printer();
  await g('G28');
  const f = await shaper(g);
  check(f.every((v) => near(v, 55, 4)), `the input shaper: ${f.join(', ')} Hz (55 on the printer)`);
}
if (wants('belts')) {
  const { g } = await printer({ belts: 0.7 });
  await g('G28');
  const f = await shaper(g);
  check(f.every((v) => v < 48), `loose belts: ${f.join(', ')} Hz`);
}
if (wants('ripple')) {
  const { g } = await printer();
  await g('G28');
  const total = async () => (await g('MOTOR_RIPPLE_MEASURE SPEEDS=30,60,90')).join('\n').match(/above the noise: h1 (\d+).*?h2-h8 (\d+)/g).map((l) => l.match(/\d+/g).map(Number)).map((v) => v[1] + v.at(-1));
  const before = await total(), r = await g('MOTOR_RIPPLE_CALIBRATE'), after = await total();
  check(!errors(r).length, `the ripple calibration runs (${errors(r).join(' ') || 'no error'})`);
  check(after.every((v, i) => v < before[i] / 4), `the ripple above the noise, nm: X ${before[0]} -> ${after[0]}, Y ${before[1]} -> ${after[1]}`);
}
process.exit(fails ? 1 : 0);
