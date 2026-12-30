// SPDX-License-Identifier: GPL-3.0-or-later
// The Creator 5 Pro for heads.mjs: four tools in docks, one carriage
//
// Copyright (C) 2026  Hunter Laux

import { startPrinter } from './c5printer.mjs';
import { bedSurface } from '../../src/emu/world.js';
import { TOOL_DROP, TOOL_XY } from '../../src/emu/c5sense.js';

export async function start(o) {
  const p = await startPrinter(o);
  const w = p.world;
  return {
    ...p,
    status: (n) => JSON.parse(p.py.runPython(`import json, sys
_p = sys.modules['klippy'].kiln_printer
json.dumps(_p.lookup_object('${n}').get_status(_p.get_reactor().monotonic()), default=str)`)),
    gcodes: '/home/klipper/printer_data/gcodes',

    // The heads: changed to and from in the tests, in this order
    heads: [1, 2, 3],
    hotends: ['extruder', 'extruder1', 'extruder2', 'extruder3'],
    /** the head at work, as the world has it (not what klippy thinks) */
    held: () => w.heldTool(),
    /** every axis' place, mm */
    axes: () => w.position(),
    /** where the tip of the nozzle at work really is (the probe pin's, with no tool on): X, Y, the height over a flat bed */
    nozzle: () => {
      const [x, y, z] = w.position(), n = w.heldTool();
      return n < 0 ? [x, y, z] : [x - TOOL_XY[n][0], y - TOOL_XY[n][1], z - TOOL_DROP[n]];
    },
    /** the bed mesh a print loads */
    useMesh: ['BED_MESH_PROFILE LOAD=default'],
    /** the nozzles' real places saved, as after a calibration (the simulated printer starts with older ones) */
    knowNozzles: async () => { for (const [n, xy] of TOOL_XY.entries()) await p.gcode(`SAVE_VARIABLE VARIABLE=tool_offset_t${n} VALUE="[${[...xy, TOOL_DROP[n]]}]"`); },
    /** head n's height was never measured (nor the factory's kept) */
    forget: async (n) => {
      await p.gcode(`SAVE_VARIABLE VARIABLE=tool_offset_t${n} VALUE=None`);
      await p.gcode('SET_GCODE_VARIABLE MACRO=_KILN_UNIT VARIABLE=station_z VALUE=-99');
    },
    /** the real shape of the plate at x, y, as its probe sees it */
    plate: bedSurface,
    /** what the gantry needs before Z and the mesh are right */
    levelFirst: [],
    /** where the nozzles really are: X/Y from T0's, and how far each is below the probe pin */
    nozzles: { xy: TOOL_XY, height: TOOL_DROP },
    /** the bed free for what measures the nozzles */
    clearBed: () => w.setPlate(false),
    /** the ways to probe a mesh, as BED_MESH_CALIBRATE takes them */
    meshWays: [''],
    /** what went wrong in the world so far */
    harm: () => [...w.collisions, ...w.log.filter((l) => /DROPPED/.test(l))],

    // What can be wrong with head n's change
    faults: {
      gone: { on: (n) => { w.faults.missing = [n]; }, off: () => { w.faults.missing = []; } },
      'not-held': { on: () => { w.faults.noGrip = true; }, off: () => { w.faults.noGrip = false; } },
    },
    // What can be wrong with a heater: hotend n or 'bed'
    heaterFaults: Object.fromEntries(Object.entries({ dead: 'heaterDead', stuck: 'heaterStuck', open: 'sensorOpen', loose: 'sensorLoose' })
      .map(([what, f]) => [what, (n) => { w.faults[f] = [n]; }])),
    /** what heater n has really reached, C */
    heat: (n) => (n === 'bed' ? p.thermal.temps().bed : p.thermal.temps().hotends[n]),
    /** after a restart with a head on: back to homed and ready */
    afterRestart: ['TOOL_RECOVER', 'G28'],
    /** after a failed change, what somebody types first to change by hand */
    lookFirst: ['TOOL_DOCK_LOOK OUT=1'],

    /** a print's first lines: the bed at 50 C, the heads at 200 C, `first` on */
    printStart: (first, heads) => [`PRINT_START BED=50 EXTRUDER=200 TOOL=${first} ${heads.map((n) => `T${n}_TEMP=200`).join(' ')}`],
    printEnd: ['PRINT_END'],

    /** from X100 Y100: moves that go into the docks */
    intoDocks: ['G1 X300 F9000', 'G1 X300 Y200 F9000'],
    /** with nothing homed: homes along the docks */
    homesAlongDocks: 'G28 Y',
  };
}
