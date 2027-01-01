// SPDX-License-Identifier: GPL-3.0-or-later
// The Creator 5's calibrations on the simulated sensors (src/emu/c5sense.js):
// the alignment bowl, the motors' ripple, the input shaper; and what a
// dirty nozzle, a carriage put back wrong, loose belts or a plate left on
// do to them. usage: node --experimental-wasm-jspi mcu/test/calibrate.mjs [what ...]
//
// Copyright (C) 2026  Hunter Laux

import { startPrinter } from './c5printer.mjs';
import { BOWL, TOOL_DROP, TOOL_XY } from '../../src/emu/c5sense.js';

const PARTS = ['bowl', 'dirty', 'carriage', 'guided', 'smear', 'moved', 'shaper', 'belts', 'ripple'];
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
  const p = await startPrinter({ faults, onResponse: (s) => said.push(s), log: (s) => { if (process.env.LOG && new RegExp(process.env.LOG).test(s)) console.log(s); } });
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
  // (what the bowl then says of the nozzles: heads.mjs, xy-alignment and nozzle-height)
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
// The guided run (KILN_NOZZLE_BOWL), its first answer each time but where
// `answers` has another; the plate off and on when it asks
async function guided({ p, said }, answers = {}, hands = () => {}) {
  let at = said.length;
  const asked = [];
  p.host.gcode('KILN_NOZZLE_BOWL');
  for (let t = p.now() + 7200; p.now() < t;) {
    await p.wait(1);
    const text = said.slice(at).join('\n');
    if (/Setup \w+: (done|failed|aborted)/i.test(text)) return { asked, end: text.match(/Setup \w+: (?:done|failed|aborted).*/i)[0] };
    const q = text.match(/prompt_begin (.*)[^]*?prompt_show/);
    if (!q) continue;
    at = said.length;
    asked.push(q[1]);
    if (/^Build plate o/.test(q[1])) p.world.setPlate(/on$/.test(q[1]));
    hands(q[1]);
    const own = Object.keys(answers).find((k) => q[1].includes(k));
    p.host.gcode(own ? `SETUP_WIZARD_STEP ACTION=answer ANSWER=${answers[own]}` : q[0].match(/prompt_button [^|]*\|([^|\n]*)/)[1]);
  }
  return { asked, end: 'no end' };
}
if (wants('guided')) {
  const { asked, end } = await guided(await printer(), { 'nozzles clean': 'ok' });
  check(/done/.test(end) && !asked.some((q) => /dock|line up|in the way/.test(q)), `the guided run, the carriage where it was: ${asked.length} questions, none about the docks (${asked.join('; ')}): ${end}`);
}
// The page's Make the nozzle dirty on T2, then the guided run: its height
// gives it away, and wiped as the run asks it measures right
if (wants('smear')) {
  const pr = await printer(), { p } = pr;
  p.world.hand('smear', 2);
  const from = pr.said.length;
  const { asked, end } = await guided(pr, { 'nozzles clean': 'ok' }, (q) => {
    for (const [re, act] of [[/^T(\d): clean its nozzle/, 'take'], [/^Wipe T(\d)/, 'wipe'], [/^Put T(\d) back/, 'back']]) {
      const m = re.exec(q);
      if (m) p.world.hand(act, +m[1]);
    }
  });
  const said = [...new Set(pr.said.slice(from))].join('\n');
  if (process.env.SAID) console.log(said);
  check(/T2 changed a lot/.test(said) && asked.some((q) => /^Wipe T2/.test(q)), `T2's plastic is noticed and wiped off (${asked.join('; ')})`);
  check(/done.*X\/Y saved/.test(end) && !p.world.hands().dirty.some(Boolean), `the run ends, every nozzle clean: ${end}`);
  const h = [...end.matchAll(/T(\d) ([\d.]+)/g)].map((m) => +m[2]), off = h.map((v, n) => v - TOOL_DROP[n]);
  check(h.length === 4 && off.every((v) => near(v, off[0], 0.05)), `the heights agree: ${off.map((v) => v.toFixed(3))} mm from the nozzles' own`);
  const x = [...(said.match(/X\/Y saved: (.*)/)?.[1] ?? '').matchAll(/T(\d) X ([-+.\d]+) Y ([-+.\d]+)/g)].map((m) => [+m[2], +m[3]]);
  check(x.length === 4 && x.every(([a, b], n) => near(a, TOOL_XY[n][0], 0.05) && near(b, TOOL_XY[n][1], 0.05)), `X and Y right: ${JSON.stringify(x)}`);
}
if (wants('moved')) {
  const { asked, end } = await guided(await printer({ carriage: [0.4, -0.2] }), { 'nozzles clean': 'ok' });
  check(/done/.test(end) && asked.some((q) => /line up/.test(q)), `the carriage back 0.4, -0.2 mm off: the docks corrected on the way (${asked.join('; ')}): ${end}`);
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
  const told = r.filter((l) => /ripple \d+ nm -> /.test(l)).map((l) => +/(\d+) % less/.exec(l)?.[1]);
  check(told.length === 2 && told.every((v) => v > 60), `it says how much went: ${told.join(', ')} %`);
  check(after.every((v, i) => v < before[i] / 4), `the ripple above the noise, nm: X ${before[0]} -> ${after[0]}, Y ${before[1]} -> ${after[1]}`);
}
process.exit(fails ? 1 : 0);
