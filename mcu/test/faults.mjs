// SPDX-License-Identifier: GPL-3.0-or-later
// What Kiln does when the Creator 5 breaks: each part is a failure from
// docs/failure-modes.md, on the simulated printer (world.js, thermal.js
// faults). usage: node --experimental-wasm-jspi mcu/test/faults.mjs [part ...]
//
// Copyright (C) 2026  Hunter Laux

import { startPrinter } from './c5printer.mjs';

const PARTS = ['nozzle-out', 'nozzle-out-idle', 'missing-tool', 'no-grip', 'heater-dead', 'heater-stuck', 'sensor-open', 'sensor-loose', 'bed-dead', 'filament-stuck', 'filament-runout', 'hands', 'filament-change'];
const what = process.argv.slice(2);
if (!what.length) {
  // each in a process of its own: one Python to a process
  const { spawnSync } = await import('node:child_process');
  const bad = PARTS.filter((w) => spawnSync(process.execPath, [...process.execArgv, process.argv[1], w], { stdio: 'inherit' }).status);
  console.log(bad.length ? `failed: ${bad.join(', ')}` : 'all passed');
  process.exit(bad.length ? 1 : 0);
}
const part = what[0];
let fails = 0;
const check = (ok, name) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${part}: ${name}`); if (!ok) fails++; };
const said = [];
let missing = ''; // the message about a nozzle that is out
let reason = ''; // why Klipper shut down (its log)
const printer = async (faults) => {
  const p = await startPrinter({ faults, onResponse: (s) => said.push(s), log: (s) => { missing ||= /(T\d.*: no temperature reading.*)/.exec(s)?.[1] ?? ''; reason ||= /Transition to shutdown state: (.*)/.exec(s)?.[1] ?? ''; if (/shutdown: (ADC.*)/.test(s) && !reason.includes('ADC')) reason += ` (${/shutdown: (ADC.*)/.exec(s)[1]})`; if (process.env.LOG && new RegExp(process.env.LOG).test(s)) console.log(s.slice(0, 300)); } });
  // answers with every line up to the command's end, or what came in `s` of printer time
  p.do = async (line, s = 900) => { const n = said.length; await Promise.race([p.gcode(line), p.wait(s)]); return said.slice(n); };
  p.until = async (re, s) => { const n = said.length; for (let t = p.now() + s; p.now() < t;) { const m = said.slice(n).find((l) => re.test(l)); if (m) return m; await p.wait(1); } return null; };
  return p;
};
const error = (r) => r.filter((l) => l.startsWith('!!')).join(' ').slice(0, 200);
const hot = (p, i) => p.thermal.temps().hotends[i];

if (part === 'missing-tool' || part === 'no-grip') {
  const p = await printer(part === 'no-grip' ? { noGrip: true } : { missing: [1] });
  const h = error(await p.do('G28'));
  if (h) console.log(`     G28: ${h}`);
  const e = error(await p.do('SELECT_TOOL T=1'));
  check(e && p.world.heldTool() === -1, `the tool change stops: ${e}`);
  check(!p.world.collisions.length, `the carriage hits nothing (${p.world.collisions.join('; ')})`);
}
if (part === 'hands') {
  // what a visitor's hands do to a toolhead (world.js hand()), as the printer sees it
  const p = await printer();
  const w = p.world, dock = async (i) => { await p.wait(1); return error(await p.do(`SELECT_TOOL T=${i}`, 60)); };
  check(!w.hand('wipe', 1) && /off its dock/.test(w.handNote), `in its dock nothing can be done to it: ${w.handNote}`);
  check(w.hand('take', 1), 'T1 off its dock');
  await p.do('G28');
  check(/T1/.test(await dock(1)), 'the printer notices that T1 is gone');
  w.faults.dirty = [0, 0.15, 0, 0];
  check(!w.hand('wipe', 1) && /hard/.test(w.handNote), `cold, the plastic stays: ${w.handNote}`);
  p.host.gcode('KILN_TOOL_TEMP T=1 S=220');
  await p.wait(60);
  check(hot(p, 1) > 200 && w.hand('wipe', 1) && !w.faults.dirty[1], `it heats in the hand (${hot(p, 1).toFixed(0)} C) and is wiped`);
  await p.do('KILN_TOOL_TEMP T=1 S=0');
  check(w.hand('back', 1) && !w.hands().inHand.length, 'back in its dock');
  await p.do('G28');
  const e = await dock(1);
  check(!e && w.heldTool() === 1, `the printer picks it up again ${e}`);
  check(!w.hand('take', 1) && /carriage/.test(w.handNote), `the carriage doesn't let go: ${w.handNote}`);
  check(!w.collisions.length, `nothing was hit (${w.collisions.join('; ')})`);
}
if (part === 'filament-change') {
  // T1: cut with the lever, pulled out, the new one pushed in, LOAD_FILAMENT
  const p = await printer();
  const w = p.world, f = w.filaments[1], NEW = { color: 0x0000ff, type: 'PETG' };
  const seen = async () => { await p.wait(2); return p.host.status?.('filament_switch_sensor filament_t1')?.filament_detected ?? f.atSwitch; };
  check(!w.hand('pull', 1) && /Cut it first/.test(w.handNote), `cold it doesn't come out whole: ${w.handNote}`);
  check(w.hand('cut', 1) && w.hand('pull', 1), 'cut and pulled out');
  check(!(await seen()), 'its switch says so');
  const e = error(await p.do('LOAD_FILAMENT T=1', 400));
  check(f.out === 0, `loading without filament puts nothing out ${e}`);
  await p.do('UNSELECT_TOOL', 120);
  check(!w.hand('feed', 1, NEW) && /tube/.test(w.handNote), `docked it doesn't go in: ${w.handNote}`);
  check(w.hand('take', 1) && w.hand('feed', 1, NEW) && w.hand('back', 1) && await seen(), 'in the hand it does; back in its dock');
  const l = error(await p.do('LOAD_FILAMENT T=1', 400));
  check(!l && f.out > 60, `LOAD_FILAMENT: ${f.out.toFixed(0)} mm out ${l}`);
  check(f.old < 0.05, `the old color is gone: ${(f.old * 100).toFixed(1)} % left`);
}
if (['heater-dead', 'heater-stuck', 'sensor-open', 'sensor-loose', 'bed-dead'].includes(part)) {
  const p = await printer();
  const f = p.world.faults;
  const off = () => said.some((l) => /Klipper state: Shutdown/.test(l));
  if (part === 'heater-dead') f.heaterDead = [0];
  if (part === 'sensor-loose') f.sensorLoose = [0];
  if (part === 'bed-dead') f.heaterDead = ['bed'];
  p.host.gcode(part === 'bed-dead' ? 'M140 S60' : 'KILN_TOOL_TEMP T=0 S=200');
  if (part === 'heater-stuck' || part === 'sensor-open') {
    await p.wait(60);
    check(Math.abs(hot(p, 0) - 200) < 10, `it was at ${hot(p, 0).toFixed(0)} C first`);
    if (part === 'heater-stuck') f.heaterStuck = [0]; else f.sensorOpen = [0];
  }
  let top = 0;
  const t0 = p.now();
  while (p.now() < t0 + 400 && !off()) { await p.wait(1); top = Math.max(top, hot(p, 0)); }
  await p.wait(2);
  check(off(), `Klipper stops the printer after ${(p.now() - t0).toFixed(0)} s: ${reason.slice(0, 160)}`);
  if (part !== 'bed-dead') {
    for (let i = 0; i < 60; i++) { await p.wait(1); top = Math.max(top, hot(p, 0)); }
    check(hot(p, 0) < top - 10 || top < 60, `the nozzle got to ${top.toFixed(0)} C, a minute later ${hot(p, 0).toFixed(0)} C and falling`);
  }
}
if (part === 'nozzle-out' || part === 'nozzle-out-idle') {
  const n = part === 'nozzle-out' ? 0 : 2;
  const p = await printer();
  if (!n) { p.host.gcode('KILN_TOOL_TEMP T=0 S=200'); await p.wait(60); }
  p.world.faults.nozzleOut = [n];
  const t = p.now();
  while (p.now() < t + 60 && !said.some((l) => /Klipper state: Shutdown/.test(l))) await p.wait(0.5);
  const s = p.now() - t;
  await p.wait(3);
  check(missing.startsWith(`T${n}: `), `after ${s.toFixed(1)} s (${reason}), the message: ${missing}`);
}
if (part === 'filament-stuck' || part === 'filament-runout') {
  const p = await printer({ runout: [] });
  const lines = ['G90', 'M83', 'G28', 'SELECT_TOOL T=0', 'M104 S210', 'G1 X100 Y100 Z40 F6000', 'M109 S210'];
  for (let i = 0; i < 400; i++) lines.push(`G1 X${i % 2 ? 100 : 130} Y${60 + (i % 100)} E2 F900`);
  p.py.FS.mkdirTree('/home/klipper/printer_data/gcodes');
  p.py.FS.writeFile('/home/klipper/printer_data/gcodes/fault.gcode', lines.join('\n') + '\n');
  p.host.gcode('SDCARD_PRINT_FILE FILENAME=fault.gcode');
  for (let t = p.now() + 900; p.now() < t && p.world.extruder.mm < 100;) await p.wait(1);
  check(p.world.extruder.mm >= 100, `printing, ${p.world.extruder.mm.toFixed(0)} mm fed`);
  const at = p.world.extruder.mm, n = said.length;
  p.world.faults[part === 'filament-stuck' ? 'stuck' : 'runout'] = [0];
  let paused = null;
  for (let t = p.now() + 600; p.now() < t && !paused;) { await p.wait(1); paused = said.slice(n).find((l) => /pause|runout|ran out|filament/i.test(l)); }
  const fed = p.world.extruder.mm;
  await p.wait(60);
  check(paused, `noticed after ${(fed - at).toFixed(0)} mm: ${paused?.slice(0, 170)}`);
  check(p.world.extruder.mm - fed < 60, `the print waits (${(p.world.extruder.mm - fed).toFixed(0)} mm more in the next minute)`);
}
process.exit(fails ? 1 : 0);
