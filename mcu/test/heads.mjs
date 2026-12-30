// SPDX-License-Identifier: GPL-3.0-or-later
// Printers with several heads on Kiln's shared code: the same tests on each.
// What a printer has of its own (its heads, what can break, how a print
// starts, where its docks are) is in heads-<printer>.mjs; how it does
// things (the bowl or a camera, ...) in Kiln OS's description of it.
//
// usage: node --experimental-wasm-jspi mcu/test/heads.mjs [PRINTER...] [TEST...]
//   PRINTER: c5 (staged with py/stage_kiln.sh), m1d (py/m1d/stage_kiln.sh);
//            default all
//   TEST:    default all, each on a printer that has just started
//   JOBS=n:  so many at a time (default 2); VERBOSE=1: the console's lines
//
// To add a printer: heads-<name>.mjs with a start() like the others', and its
// name in PRINTERS.
//
// Copyright (C) 2026  Hunter Laux

import { spawn } from 'node:child_process';

const PRINTERS = ['c5', 'm1d'];
const near = (a, b, d = 0.01) => a.every((v, i) => Math.abs(v - b[i]) < d);
const mm = (a) => a.map((v) => v.toFixed(1)).join(' ');
// The head at work and its part fan, as the shared code says them; a printer
// whose Klipper says them elsewhere has its own (p.tool, p.partFan)
const toolOf = (p) => p.tool?.() ?? p.status('toolchanger').tool_number;
const partFan = (p) => p.partFan?.() ?? p.status('toolchanger').part_fan;
// something by hand while a print is paused, the head left somewhere else
const AWAY = ['G91', 'G1 Z20 F600', 'G90', 'M83'];

// A failed change in a print: what is wrong when the print comes to its
// second head, and what somebody does until RESUME
const FAILED = {
  'resume-not-held': { fault: 'not-held' },
  'resume-gone': { fault: 'gone' },
  'resume-by-hand': { fault: 'not-held', hands: (p) => [...p.lookFirst, 'T0', ...AWAY] },
  'resume-by-hand-hot': { fault: 'gone', hands: (p) => [`M104 T${p.heads[2]} S200`, `T${p.heads[2]}`, 'T0', ...AWAY] },
  'resume-still-broken': { fault: 'not-held', twice: true },
  cancel: { fault: 'not-held', cancel: true },
};

const TESTS = {
  /** each head picked up by hand, one after the other */
  async change(t) {
    const { p, run, check } = t;
    await run('G28', true);
    for (const n of [...p.heads, p.heads[0]]) {
      await run(`T${n}`, true);
      const c = toolOf(p);
      check(p.held() === n && c === n, `T${n}: it is on (T${p.held()}), klippy says T${c}`);
    }
    await run('M400', true);
    await p.wait(1);
    const at = p.axes();
    await run(`T${p.heads[0]}`, true);
    await run('M400', true);
    await p.wait(1);
    check(near(p.axes(), at), 'the same head again: nothing moves');
  },

  /** only a change goes into the docks */
  async docks(t) {
    const { p, run, check } = t;
    const from = p.axes(), refused = await run(p.homesAlongDocks);
    await p.wait(3);
    check(refused && near(p.axes(), from), `nothing homed, ${p.homesAlongDocks}: ${refused || 'not refused'}`);
    await run('G28', true);
    for (const n of p.heads) {
      await run(`T${n}`, true);
      for (const line of p.intoDocks) {
        for (const l of ['G90', 'G1 Z10 F600', 'G1 X100 Y100 F9000', 'M400']) await run(l, true);
        await p.wait(1);
        const at = p.axes(), e = await run(line);
        await p.wait(3);
        check(/out of range/i.test(e) && near(p.axes(), at), `T${n} on, ${line}: ${e || 'not refused'}`);
      }
    }
  },

  /** a print with three heads */
  async print(t) {
    const { p, check, until } = t, [a, b, c] = p.heads;
    const order = [a, b, c, a];
    t.print([a, b, c], order.flatMap((n, i) => [
      ...(i ? [`T${n}`] : []), `G1 X${100 + 10 * i} Y110 F6000`, `G1 X${105 + 10 * i} E${(i + 1) * 2} F1200`, `M117 at ${i}`, 'G4 P3000',
    ]));
    for (const [i, n] of order.entries()) {
      await until(() => p.status('display_status').message === `at ${i}`, 1500, `it prints with T${n}`);
      await p.wait(1);
      const g = p.status('gcode_move'), temp = p.status(p.hotends[n]).temperature;
      check(p.held() === n && Math.abs(temp - 200) < 8, `T${n} prints, at ${temp.toFixed(0)} C`);
      check(near(g.gcode_position, [105 + 10 * i, 110, 5, (i + 1) * 2], 0.001) && g.absolute_extrude, `where the file says: ${mm(g.gcode_position)}`);
      check(Math.abs(partFan(p) - 0.5) < 0.01, `its part fan: ${partFan(p)}`);
    }
    await until(() => t.state() !== 'printing', 600, 'the end');
    check(t.state() === 'complete', `the end: ${t.state()}`);
  },

  /** homing finds the axes, and fast moves keep them */
  async home(t) {
    const { p, run, check } = t;
    const real = async (what) => {
      await run('M400', true);
      await p.wait(1);
      const says = p.status('toolhead').position.slice(0, 2), is = p.nozzle();
      check(near(says, is, 0.1), `${what}: X and Y are where klippy has them (${mm(says)}, really ${mm(is.slice(0, 2))})`);
      return is;
    };
    for (const l of ['G28', ...p.levelFirst]) await run(l, true);
    const [x, y, z] = await real('G28');
    const over = z - p.plate(x, y);
    check(Math.abs(over - p.status('toolhead').position[2]) < 0.1, `Z too: ${over.toFixed(2)} over the plate, klippy says ${p.status('toolhead').position[2].toFixed(2)}`);
    for (const [px, py] of [[10, 200], [250, 20], [10, 20], [130, 130]]) {
      await run(`G1 X${px} Y${py} F${60 * p.status('toolhead').max_velocity}`, true);
      await real(`to ${px}, ${py} at full speed`);
    }
  },

  /** Z is the bed for whichever nozzle is at work, everywhere on it, and no move goes through it */
  async 'nozzle-over-bed'(t) {
    const { p, run, check } = t, LAYER = 0.3;
    await p.knowNozzles();
    for (const l of ['G28', ...p.levelFirst, ...p.useMesh]) await run(l, true);
    const gap = () => { const [x, y, z] = p.nozzle(); return z - p.plate(x, y); };
    for (const n of [...p.heads, p.heads[0]]) {
      await run(`T${n}`, true);
      let worst = 0, side = 0;
      for (const [x, y] of [[60, 60], [200, 60], [200, 200], [60, 200], [130, 130]]) {
        for (const l of ['G90', 'G1 Z3 F600', `G1 X${x} Y${y} F6000`, `G1 Z${LAYER} F600`, 'M400']) await run(l, true);
        await p.wait(0.5);
        const at = p.nozzle();
        worst = Math.abs(gap() - LAYER) > Math.abs(worst) ? gap() - LAYER : worst;
        side = Math.max(side, Math.hypot(at[0] - x, at[1] - y));
      }
      check(Math.abs(worst) < 0.08, `T${n} at Z ${LAYER} is ${LAYER} over the bed in five places, at worst ${worst.toFixed(3)} mm off`);
      check(side < 0.12, `... and where the file says in X and Y, within ${side.toFixed(3)} mm`);
      const e = await run('G1 Z-0.5 F600');
      await p.wait(2);
      check(/out of range/i.test(e) && gap() > 0, `... Z -0.5: ${e || 'not refused'}, ${gap().toFixed(2)} mm over the bed`);
      await run('G1 Z5 F600', true);
    }
  },

  /** a head nobody has measured doesn't get near the bed */
  async 'unknown-height'(t) {
    const { p, run, check } = t, [, n] = p.heads;
    await p.forget(n);
    for (const l of ['G28', ...p.levelFirst, `T${n}`, 'G90', 'G1 X130 Y130 F6000']) await run(l, true);
    const e = await run('G1 Z0.3 F600');
    await p.wait(3);
    const [x, y, z] = p.nozzle();
    check(/out of range/i.test(e) && z - p.plate(x, y) > 1, `T${n} to Z 0.3: ${e || 'not refused'}, ${(z - p.plate(x, y)).toFixed(2)} mm over the bed`);
  },

  /** Z homed again with another head on: refused, or still right */
  async 'home-with-a-head-on'(t) {
    const { p, run, check } = t, [, n] = p.heads;
    for (const l of ['G28', ...p.levelFirst, ...p.useMesh, `T${n}`]) await run(l, true);
    const e = await run('G28 Z');
    if (e) { check(true, `T${n} on, G28 Z refuses: ${e.slice(0, 160)}`); return; }
    for (const l of [`T${n}`, 'G90', 'G1 Z3 F600', 'G1 X130 Y130 F6000', 'G1 Z0.3 F600', 'M400']) await run(l, true);
    await p.wait(0.5);
    const [x, y, z] = p.nozzle(), off = z - p.plate(x, y) - 0.3;
    check(Math.abs(off) < 0.08, `T${n} on, G28 Z: Z is still right, ${off.toFixed(3)} mm off`);
  },

  /** the mesh has the plate's shape */
  async mesh(t) {
    const { p, run, check } = t;
    for (const l of ['G28', ...p.levelFirst]) await run(l, true);
    for (const [k, way] of p.meshWays.entries()) {
      await run(`BED_MESH_CALIBRATE PROBE_COUNT=3,3 ALGORITHM=lagrange PROFILE=heads${k} ${way}`, true);
      const m = p.status('bed_mesh'), rows = m.probed_matrix;
      const at = (axis, i) => m.mesh_min[axis] + ((m.mesh_max[axis] - m.mesh_min[axis]) * i) / 2;
      const off = rows.flatMap((r, j) => r.map((z, i) => z - p.plate(at(0, i), at(1, j))));
      const mean = off.reduce((a, b) => a + b, 0) / off.length, worst = Math.max(...off.map((v) => Math.abs(v - mean)));
      check(off.length === 9 && m.profile_name === `heads${k}`, `${way || 'point by point'}: 3 x 3 points, saved as ${m.profile_name}`);
      check(worst < 0.05, `the plate's shape within ${worst.toFixed(3)} mm`);
    }
  },

  /** the same print three times: each ends, and time never stands still */
  async 'prints-in-a-row'(t) {
    const { p, check, said } = t, g = [];
    for (let layer = 1; layer <= 5; layer++) {
      g.push(`G1 Z${(layer * 0.2).toFixed(1)} F600`);
      for (let r = 5; r > 0.5; r -= 0.5) {
        g.push(`G1 X${110 - r} Y${110 - r} F9000`);
        for (const [sx, sy] of [[1, -1], [1, 1], [-1, 1], [-1, -1]]) g.push(`G1 X${110 + sx * r} Y${110 + sy * r} E${(2 * r * 0.0333).toFixed(4)} F3000`);
      }
    }
    for (let n = 1; n <= 3; n++) {
      const from = said.length, t0 = p.now();
      t.print([p.heads[0]], ['M83', ...g]);
      let last = p.now(), moved = Date.now(), end = null;
      while (!end) {
        await new Promise((r) => { setTimeout(r, 250); });
        if (p.now() > last) { last = p.now(); moved = Date.now(); }
        end = said.slice(from).find((s) => /Done printing file|^!!|Shutdown/.test(s))
          ?? (Date.now() - moved > 20000 ? `the clock stands still at ${last.toFixed(6)} s` : p.now() - t0 > 1800 ? 'no end in half an hour' : null);
      }
      await p.wait(2);
      check(/Done printing/.test(end), `print ${n}: ${end} (${(p.now() - t0).toFixed(0)} s)`);
      if (!/Done printing/.test(end)) return;
    }
  },

  /** a plain pause, another head by hand, RESUME: never on with the wrong head */
  async 'pause-by-hand'(t) {
    const { p, run, check, until } = t, [a, b] = p.heads;
    t.print([a, b], ['G1 X100 Y100 F6000', 'G1 X120 E2 F1200', 'M117 now', 'G4 P10000', 'G1 X120 Y120 E4 F1200', 'G4 P15000', 'G1 X100 Y120 E6 F1200']);
    await until(() => p.status('display_status').message === 'now', 1500, 'it prints');
    await run('PAUSE', true);
    await until(() => t.state() === 'paused', 60, 'PAUSE');
    await run(`T${b}`, true);
    check(p.held() === b, `T${b} by hand`);
    const e = await run('RESUME');
    if (e) {
      check(t.state() === 'paused', `RESUME refuses: ${e}`);
      await run(`T${a}`, true);
      const again = await run('RESUME');
      check(!again, `with T${a} back it goes on ${again}`);
    }
    await until(() => t.state() === 'printing' && p.status('gcode_move').gcode_position[1] > 119.9, 200, 'the print goes on');
    await p.wait(8);
    const g = p.status('gcode_move'), temp = p.status(p.hotends[a]).temperature;
    check(p.held() === a && Math.abs(temp - 200) < 8, `with T${p.held()} at ${temp.toFixed(0)} C`);
    check(g.absolute_extrude && near(g.gcode_position, [120, 120, 5, 4], 0.001), `the print's place and modes: ${mm(g.gcode_position)}`);
    await until(() => t.state() !== 'printing', 600, 'the end');
    check(t.state() === 'complete', `the end: ${t.state()}`);
  },

  /** where each nozzle is from T0, the printer's own way */
  'xy-alignment': (t) => measured(t, 'xy_alignment'),
  /** how low each nozzle hangs, the printer's own way */
  'nozzle-height': (t) => measured(t, 'nozzle_height'),

  /** M112 while it heats, then a restart with a head on */
  async 'emergency-stop'(t) {
    const { p, run, check, until, said } = t, [a, b] = p.heads;
    for (const l of ['G28', `T${a}`, 'M140 S60', `M104 T${a} S200`]) await run(l, true);
    await p.wait(15);
    const hot = p.heat(a);
    check(hot > 60, `T${a} heats (${hot.toFixed(0)} C)`);
    p.host.gcode('M112');
    await until(() => t.down(), 10, 'M112');
    check(true, 'M112: shut down');
    await p.wait(3);
    const at = p.axes(), top = p.heat(a);
    await p.wait(30);
    check(p.heat(a) < top - 5 && near(p.axes(), at), `it cools (${top.toFixed(0)} to ${p.heat(a).toFixed(0)} C) and nothing moves`);
    const from = said.length;
    p.host.gcode('FIRMWARE_RESTART');
    await until(() => said.slice(from).some((s) => /Klipper state: Ready/.test(s)), 60, 'FIRMWARE_RESTART');
    await p.wait(3);
    check(p.hotends.every((n) => !p.status(n).target) && !p.status('heater_bed').target, 'ready again, every heater off');
    for (const l of p.afterRestart) await run(l, true);
    await run(`T${b}`, true);
    check(p.held() === b, `the next change works: T${p.held()}`);
  },
};
// A heater or its thermistor fails: klippy must stop the printer. T0 and
// the first head in a dock have boards of their own on some printers
const HEATERS = {
  'heater-dead': { fault: 'dead', on: (p) => p.heads[0] },
  'heater-stuck': { fault: 'stuck', on: () => 0, after: true },
  'sensor-open': { fault: 'open', on: (p) => p.heads[0], after: true },
  'sensor-loose': { fault: 'loose', on: () => 0 },
  'bed-dead': { fault: 'dead', on: () => 'bed' },
};
for (const [name, c] of Object.entries(HEATERS)) TESTS[name] = (t) => heater(t, c);
for (const [name, c] of Object.entries(FAILED)) TESTS[name] = (t) => failed(t, c);

// How a printer measures where its nozzles are: its description says which
// (device.toml, tool.multi's xy_alignment and nozzle_height; Kiln OS's
// docs/multihead/checklist.md). A way without a test here is a gap
const WAYS = {
  xy_alignment: {
    async alignment_bowl(t) {
      const { p, run, check } = t;
      p.clearBed();
      await run('G28', true);
      await run('TOOL_ALIGN_MEASURE TARGET=PROBE', true); // (the plate is off)
      const all = p.nozzles.xy.map((_, n) => n);
      for (const n of all) { await run(`T${n}`, true); await run(`TOOL_ALIGN_MEASURE TARGET=T${n}`, true); }
      const says = (await p.gcode('TOOL_ALIGN_RESULTS')).join('\n');
      for (const n of all.slice(1)) {
        const m = says.match(new RegExp(`T${n} offset from T0: X ([-+.\\d]+) Y ([-+.\\d]+)`));
        check(m && near([+m[1], +m[2]], p.nozzles.xy[n], 0.03), `T${n} from T0: X ${m?.[1]} Y ${m?.[2]} (really ${p.nozzles.xy[n].join(', ')})`);
      }
    },
  },
  nozzle_height: {
    async alignment_bowl(t) {
      const { p, run, check } = t;
      p.clearBed();
      await run('G28', true);
      await run('TOOL_ALIGN_MEASURE TARGET=PROBE', true);
      for (const [n, z] of p.nozzles.height.entries()) {
        await run(`T${n}`, true);
        const got = +((await p.gcode(`TOOL_ALIGN_HEIGHT TARGET=T${n}`)).join(' ').match(/nozzle ([\d.]+) below/) ?? [])[1];
        check(Math.abs(got - z) < 0.05, `T${n}: ${got} (really ${z})`);
      }
    },
    /** every nozzle presses one switch; what is saved keeps it off the bed */
    async nozzle_switch(t) {
      const { p, run, check } = t, all = p.nozzles.height.map((_, n) => n);
      for (const n of all.slice(1)) await p.forget(n);
      for (const l of ['G28', ...p.levelFirst]) await run(l, true);
      const early = await run(`T${all[1]}`) || await run(`TOOL_ALIGN_HEIGHT TARGET=T${all[1]}`);
      check(/T0 first/.test(early), `T${all[1]} before T0: ${early || 'not refused'}`);
      for (const n of all) { await run(`T${n}`, true); await run(`TOOL_ALIGN_HEIGHT TARGET=T${n}`, true); }
      await run('TOOL_ALIGN_SAVE AXES=Z', true);
      const got = p.status('kiln_multihead_offsets').offsets.map((o) => o[2]);
      const off = Math.max(...all.map((n) => Math.abs(got[n] - p.nozzles.height[n])));
      check(off < 0.02, `heights ${got.map((z) => z.toFixed(3)).join(', ')} (really ${p.nozzles.height.join(', ')}), ${off.toFixed(3)} off at most`);
      for (const n of all.slice(1)) {
        for (const l of [`T${n}`, 'G90', 'G1 Z3 F600', 'G1 X130 Y130 F6000', 'G1 Z0.3 F600', 'M400']) await run(l, true);
        await p.wait(0.5);
        const gap = p.nozzle()[2];
        check(Math.abs(gap - 0.3) < 0.03, `T${n} then prints at Z 0.3 ${gap.toFixed(3)} over the bed`);
        await run('G1 Z5 F600', true);
      }
    },
  },
};
async function measured(t, what) {
  const way = t.p.how[what];
  if (!way) t.gap(`its description doesn't say how (${what})`);
  else if (!WAYS[what][way]) t.gap(`${what} is ${way}: Kiln has nothing for that yet`);
  else await WAYS[what][way](t);
}

async function heater(t, c) {
  const { p, check, run } = t, n = c.on(p), name = n === 'bed' ? 'the bed' : `T${n}`;
  const heat = n === 'bed' ? 'M140 S60' : `M104 T${n} S200`;
  if (!c.after) p.heaterFaults[c.fault](n);
  await run(heat, true);
  if (c.after) {
    await p.wait(60);
    check(Math.abs(p.heat(n) - 200) < 10, `${name} is at ${p.heat(n).toFixed(0)} C first`);
    p.heaterFaults[c.fault](n);
  }
  const t0 = p.now();
  let top = 0;
  while (p.now() < t0 + 400 && !t.down()) { await p.wait(1); top = Math.max(top, p.heat(n)); }
  await p.wait(2);
  check(t.down(), `${name}: klippy stops the printer after ${(p.now() - t0 - 2).toFixed(0)} s, at ${p.heat(n).toFixed(0)} C: ${t.why()}`);
  if (n === 'bed') return;
  for (let i = 0; i < 60; i++) { await p.wait(1); top = Math.max(top, p.heat(n)); }
  const cools = p.heat(n) < top - 10 || top < 60;
  if (c.fault === 'stuck' && !p.how.hotend_power_switch) {
    t.gap(`a heater's switch stuck on: nothing cuts its supply (${top.toFixed(0)} C a minute later)`);
    check(!cools, 'and it does not cool (if it does, its description needs hotend_power_switch)');
  } else check(cools, `it got to ${top.toFixed(0)} C, a minute later ${p.heat(n).toFixed(0)} C and falling`);
}

async function failed(t, c) {
  const { p, run, check, until, said } = t, [a, b] = p.heads, fault = p.faults[c.fault];
  t.print([a, b], ['G1 X100 Y100 F6000', 'G1 X120 E2 F1200', 'M117 now', 'G4 P4000',
    `T${b}`, 'G1 X120 Y120 E4 F1200', 'G4 P15000', 'G1 X100 Y120 E6 F1200', `T${a}`, 'G1 X100 Y100 E8 F1200']);
  await until(() => p.status('display_status').message === 'now', 1500, 'the print comes to the change');
  fault.on(b);
  await until(() => t.state() !== 'printing', 200, 'the change fails');
  await p.wait(3);
  check(t.state() === 'paused', `the print is paused: ${said.filter((s) => s.startsWith('!!')).at(-1)}`);
  const at = p.axes(), hot = p.hotends.map((n) => p.status(n).target);
  check(p.status('heater_bed').target === 50 && hot.every((x) => !x), `the bed at ${p.status('heater_bed').target}, the nozzles off (${hot})`);
  await p.wait(20);
  check(near(p.axes(), at), `nothing moves (${mm(at)}, T${p.held()} on)`);
  if (c.cancel) {
    await run('CANCEL_PRINT');
    await p.wait(5);
    // (the bed may go down, the last axis)
    check(t.state() === 'cancelled' && near(p.axes().slice(0, -1), at) && !p.status('heater_bed').target, `canceled, the head stays, the bed off (${mm(p.axes())})`);
    check(p.axes().at(-1) > at.at(-1) - 0.01, 'the bed and the nozzle come no closer');
    return;
  }
  if (c.twice) {
    const e = await run('RESUME');
    check(e && t.state() === 'paused', `RESUME with it still broken: ${e}`);
    check(p.status('heater_bed').target === 50, 'the bed stays warm');
  }
  fault.off(b);
  await p.wait(2);
  for (const l of c.hands?.(p) ?? []) { const e = await run(l); check(!e, `by hand ${l} ${e}`); }
  const held = p.held(), e = await run('RESUME');
  check(!e, `RESUME with T${held} on (-1: none) ${e}`);
  await until(() => t.state() === 'printing' && p.status('gcode_move').gcode_position[1] > 119.9, 60, 'the print goes on');
  await p.wait(8);
  const g = p.status('gcode_move'), temp = p.status(p.hotends[b]).temperature;
  check(p.held() === b && Math.abs(temp - 200) < 8, `with T${p.held()} at ${temp.toFixed(0)} C`);
  check(g.absolute_extrude && near(g.gcode_position, [120, 120, 5, 4], 0.001), `the print's place and modes: ${mm(g.gcode_position)}`);
  check(Math.abs(partFan(p) - 0.5) < 0.01, `its part fan: ${partFan(p)}`);
  await until(() => t.state() !== 'printing', 600, 'the end');
  check(t.state() === 'complete' && p.status('gcode_macro _KILN_CHANGE').tool === -1, `T${a} again and to its end: ${t.state()}`);
}

async function one(printer, test) {
  const said = [];
  let fails = 0;
  const check = (ok, name) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${printer} ${test}: ${name}`); if (!ok) fails++; };
  const { start } = await import(`./heads-${printer}.mjs`);
  let why = '';
  const p = await start({ log: (s) => { why = /Transition to shutdown state: (.*)/.exec(s)?.[1] ?? why; }, onResponse: (s) => { said.push(s); if (process.env.VERBOSE) console.log('  <', s); } });
  p.how = JSON.parse(p.py.FS.readFile('/etc/kiln/device.json', { encoding: 'utf8' })).feature_params['tool.multi'];
  const state = () => p.status('print_stats').state;
  const t = {
    p, said, check, state,
    /** something this printer can't do yet: no failure, but said at the end */
    gap: (what) => console.log(`gap  ${printer} ${test}: ${what}`),
    /** klippy has shut down, and why (its log) */
    down: () => said.some((s) => /Klipper state: Shutdown/.test(s)),
    why: () => why.slice(0, 160),
    /** one line; its error, '' if none. must: an error ends the test */
    async run(line, must = false) {
      const e = (await p.gcode(line)).filter((s) => s.startsWith('!!')).join(' ');
      if (e && must) { check(false, `${line}: ${e}`); process.exit(1); }
      return e;
    },
    async until(done, s, what) {
      for (const end = p.now() + s; !done();) {
        if (p.now() > end) { check(false, `${what}: not in ${s} s (${state()})\n${said.slice(-8).join('\n')}`); process.exit(1); }
        await p.wait(0.5);
      }
    },
    /** start a print: at X100 Y100 Z5, absolute E, the part fan at half */
    print(heads, lines) {
      p.py.FS.mkdirTree(p.gcodes);
      p.py.FS.writeFile(`${p.gcodes}/heads.gcode`, [...p.printStart(heads[0], heads), 'G90', 'M82', 'G92 E0', 'M106 S128', 'G1 X100 Y100 Z5 F6000', ...lines, ...p.printEnd, ''].join('\n'));
      p.host.gcode('SDCARD_PRINT_FILE FILENAME=heads.gcode');
    },
  };
  await TESTS[test](t);
  check(!p.harm().length, `nothing hit or dropped ${p.harm().join('; ')}`);
  process.exit(fails ? 1 : 0);
}

const args = process.argv.slice(2);
if (args[0] === '--one') await one(args[1], args[2]);
const wrong = args.filter((a) => !PRINTERS.includes(a) && !(a in TESTS));
if (wrong.length) {
  console.error(`${wrong.join(', ')}? printers: ${PRINTERS.join(', ')}; tests: ${Object.keys(TESTS).join(', ')}`);
  process.exit(2);
}
const pick = (all) => { const some = all.filter((x) => args.includes(x)); return some.length ? some : all; };
const jobs = pick(PRINTERS).flatMap((p) => pick(Object.keys(TESTS)).map((t) => [p, t]));
const bad = [], gaps = [], total = jobs.length;
await Promise.all(Array.from({ length: Math.max(1, +(process.env.JOBS ?? 2)) }, async () => {
  for (let j; (j = jobs.shift());) {
    const child = spawn(process.execPath, [...process.execArgv, process.argv[1], '--one', ...j], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    const code = await new Promise((r) => { child.on('close', r); });
    process.stdout.write(out); // (whole, so that two at a time don't mix)
    gaps.push(...(out.match(/^gap .*$/gm) ?? []));
    if (code) bad.push(j.join(' '));
  }
}));
if (gaps.length) console.log(`\ngaps:\n${gaps.join('\n')}`);
console.log(bad.length ? `failed: ${bad.join(', ')}` : `all ${total} passed`);
process.exit(bad.length ? 1 : 0);
