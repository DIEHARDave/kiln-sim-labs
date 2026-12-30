// SPDX-License-Identifier: GPL-3.0-or-later
// The Sovol M1D for heads.mjs: T0 fixed on one carriage, T1 to T6 in docks
// for the other. Stock Klipper with Kiln's shared code, host and boards
// (py/m1d/stage_kiln.sh), a try that is only for the simulator
//
// Copyright (C) 2026  Hunter Laux

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFirmware } from './m1dqemuprinter.mjs';
import { NOZZLE_OFF } from '../../src/emu/m1dworld.js';

const SIM = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FRONT_Y = 332, CARRIAGES_MM = 60; // in front of the docks; the least between the carriages

export async function start({ log, onResponse }) {
  const p = await startFirmware({
    dir: process.env.M1D ?? path.join(SIM, 'build/m1d-kiln'), log, onResponse, onShutdown: () => {},
    onEnd: (why) => { console.log(`FAIL ${why}`); process.exit(1); },
  });
  // Klipper needs a while to line up the clocks of seven boards: homed right
  // after the start, X or Y could be up to 0.2 mm off here
  await p.wait(15);
  const w = p.world, hits = [];
  let lockStuck = false, entered = null, close = false;
  // The world has no walls: what a real changer would hit is watched here,
  // at every step of the lockstep. And the lock's fault
  const changer = w._changer.bind(w);
  w._changer = (turned) => {
    const { x, x1, y } = w.pos;
    if (y < FRONT_Y) entered = null;
    else if ((entered ??= x1) !== null && Math.abs(x1 - entered) > 1) {
      hits.push(`the changer moved along the docks at Y ${y.toFixed(1)}, from X ${entered.toFixed(1)} to ${x1.toFixed(1)}`);
      entered = x1;
    }
    if (x1 - x < CARRIAGES_MM && !close) hits.push(`the carriages ${(x1 - x).toFixed(1)} mm apart`);
    close = x1 - x < CARRIAGES_MM;
    changer(lockStuck ? 0 : turned);
  };
  const at = () => { // the tip of the nozzle at work
    if (p.status('dual_carriage').carriage_0 === 'PRIMARY') return [w.pos.x, w.pos.y, w.gap()];
    const [ox, oy, oz] = NOZZLE_OFF[w.head === null ? 0 : w.head + 1];
    return [w.pos.x1 - ox, w.pos.y - oy, w._z(w.pos.x1, w.pos.y) - oz];
  };
  // Their real places, as if they had been measured: Kiln measures the
  // heights here (the heights test), X/Y not yet
  const knowNozzles = async () => { for (const n of [1, 2, 3, 4, 5, 6]) await p.gcode(`SAVE_VARIABLE VARIABLE=tool_offset_t${n} VALUE="[${NOZZLE_OFF[n]}]"`); };
  await knowNozzles();
  const heater = (n) => (n === 'bed' ? [p.boards.main, 0] : n ? [p.boards.nozzle, n - 1] : [p.boards.t0, 0]);
  return {
    ...p,
    gcodes: '/home/sovol/printer_data/gcodes',
    heads: [1, 2, 0],
    hotends: ['extruder', ...[1, 2, 3, 4, 5, 6].map((n) => `extruder${n}`)],
    // (T0 is always on its carriage: it works while the other one is parked)
    held: () => (p.status('dual_carriage').carriage_0 === 'PRIMARY' ? 0 : w.head === null ? -1 : w.head + 1),
    axes: () => [w.pos.x, w.pos.x1, w.pos.y, w.pos.z],
    nozzle: at,
    useMesh: [],
    knowNozzles,
    nozzles: { height: NOZZLE_OFF.map((o) => o[2]) },
    forget: (n) => p.gcode(`SAVE_VARIABLE VARIABLE=tool_offset_t${n} VALUE=None`),
    plate: () => 0, // the model's plate is flat
    levelFirst: ['QUAD_GANTRY_LEVEL', 'G28 Z'],
    // (its mesh height, 1.5 mm, is for the scan: point by point, the probe
    // starts at 3.5 mm)
    meshWays: ['METHOD=rapid_scan', 'HORIZONTAL_MOVE_Z=5'],
    harm: () => [...hits, ...w.log.filter((l) => /which has its nozzle/.test(l))],
    faults: {
      gone: { on: (n) => w.set({ dock: n, in: false }), off: (n) => { if (!w.docked[n - 1] && w.head !== n - 1) w.set({ dock: n, in: true }); } },
      'not-held': { on: () => { lockStuck = true; }, off: () => { lockStuck = false; } },
    },
    heaterFaults: Object.fromEntries(['dead', 'stuck', 'open', 'loose'].map((what) => [what, (n) => { const [b, i] = heater(n); b.heaterFault(i, what); }])),
    heat: (n) => { const [b, i] = heater(n); return b.heat[i] ?? 25; },
    afterRestart: ['G28'],
    lookFirst: [],
    printStart: (first, heads) => ['G28', 'M140 S50', ...heads.map((n) => `M104 T${n} S200`), `M109 T${first} S200`, `T${first}`],
    printEnd: ['TURN_OFF_HEATERS'],
    intoDocks: ['G1 Y340 F9000', 'G1 X200 Y340 F9000'],
    homesAlongDocks: 'G28 X',
  };
}
