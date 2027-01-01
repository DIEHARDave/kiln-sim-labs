// SPDX-License-Identifier: GPL-3.0-or-later
// The Creator 5 Pro around its boards: where the head is, from the main
// board's motor angles (its motor model), and what that trips: the X
// switch on the main board, the Y switch on the toolhead board. The
// lockstep host calls update() before it lets the boards run on, so a
// switch changes within one step of the head reaching it.
//
// Copyright (C) 2026  Hunter Laux

import { AT_DOCK_MM, DOCKS, SWEEP_MM, collision } from './c5docks.js';
import { C5Sense } from './c5sense.js';
import { C5Filament, SPOOLS } from './c5filament.js';
import { HeadPath, RecentMotion } from './headpath.js';

const TAU = Math.PI * 2;

// Kiln OS creator5.cfg: the X switch on the main board's PA15 (low when
// pressed, "!PA15", as stock's [hd_home X] and the bench reading), the Y
// switch on the toolhead board's PA15 (low when pressed, "!eboard:PA15");
// both at position 0
const PORT_A = 0;
const X_SWITCH = { port: PORT_A, pin: 15, pressed: 0 };
const Y_SWITCH = { port: PORT_A, pin: 15, pressed: 0 };

// The tool changer (Kiln OS creator5.cfg, toolchanger.cfg). On the heater
// board, per tool: the dock switch (tool in its dock) and the grip switch
// (tool held by the carriage's grip), all "^!": pressed reads low
const HEATER_PORT = { A: 0, B: 1, C: 2, D: 3 };
const pin = (name) => ({ port: HEATER_PORT[name[1]], pin: +name.slice(2), pressed: 0 });
const DOCK_SWITCH = ['PC12', 'PC4', 'PB14', 'PC5'].map(pin);
const GRIP_SWITCH = ['PC10', 'PB6', 'PD2', 'PA12'].map(pin);
// The carriage's grip motor on the toolhead board: manual_stepper
// gear_stepper, step PC14, dir PA2, 20 full steps x 16 per 0.00215841 mm;
// its endstop at the open end, !eboard:PC15 (pressed reads low)
const GRIP_STEP = { port: 2, pin: 14 }, GRIP_DIR = { port: 0, pin: 2 };
const GRIP_MM_PER_STEP = 0.00215841 / (20 * 16);
const GRIP_ENDSTOP = { port: 2, pin: 15, pressed: 0 };
const GRIP_CLOSED_MM = 0.04; // gripped past this (stock grips with +0.07)
// The extruder motor on the toolhead board (step PB14, dir PB15; Kiln OS's
// creator5.cfg: 200 x 16 x 6.5:1 per 18.2 mm): it pushes the held tool's
// filament, whose motion sensor's encoder (heater board PA15, PB13, PB11,
// PB12, [filament_motion_sensor motion_t0-3]) gives an edge per ENCODER_MM
// (the real one's resolution is not known)
const E_STEP = { port: 1, pin: 14 }, E_DIR = { port: 1, pin: 15 };
export const E_MM_PER_STEP = 18.2 / (200 * 16 * 6.5);
const ENCODER = [[0, 15], [1, 13], [1, 11], [1, 12]].map(([port, p]) => ({ port, pin: p }));
const ENCODER_MM = 1;
// The filament switches (heater board, [filament_switch_sensor filament_t0-3], "!"): filament there reads low
const FILAMENT = ['PC13', 'PC14', 'PC3', 'PA2'].map(pin);
// The docks as bodies the carriage can hit: c5docks.js
const EV_GPIO_LEVEL = 1;
// The probe pin's oscillator on the toolhead board's frequency counter
// (creator5_pin_probe.py, the tested unit): about 1.582 MHz at rest, the
// frequency rising with the push, up to +28 kHz under a firm one; Kiln's
// trigger is at rest + 2 kHz. Here it rises 40 kHz per mm the bed pushes
// the pin in (assumed), from where the bed meets the pin (world Z 0)
const PROBE_REST_HZ = 1.582e6, PROBE_HZ_PER_MM = 40000, PROBE_MAX_HZ = 28000;
// The probe pin's place from the nozzle (probe-kiln.cfg x_offset, y_offset)
const PIN_OFFSET = [-13, -4];

/**
 * How far the bed's surface is above world Z 0 at (x, y), in mm: a plate is
 * never flat. Here a slight tilt and a shallow bowl, about 0.2 mm from the
 * lowest point to the highest (assumed, a plausible used plate), so a bed
 * mesh has a shape to find.
 */
export function bedSurface(x, y) {
  const u = (x - 121) / 121, v = (y - 125) / 125;
  return 0.06 * u - 0.04 * v + 0.08 * (u * u + v * v) - 0.05;
}

// By hand (hand()): the least a nozzle must be to wipe plastic off it (C),
// and what a print leaves on a tip (mm longer; assumed) once this much
// filament went through (mm) and the tool is back in its dock
const WIPE_C = 150;
const DIRT_MM = 0.15;
const SMEAR = [0.35, 180]; // on the nozzle's side: mm, toward which side (c5sense.js)
const DIRT_AFTER_MM = 20;

export class C5World {
  /**
   * @param {object} o
   * @param {import('./kilnboard.js').KilnBoard | import('./wasmboard.js').WasmBoard} o.main  the main board (motors, X switch)
   * @param {import('./kilnboard.js').KilnBoard | import('./wasmboard.js').WasmBoard} o.eboard  the toolhead board (Y switch)
   * @param {number[]} [o.origin]  where the head is at power-on (mm): the firmware can't know
   * @param {{a: number, b: number, z: number}} [o.rd]  mm per motor turn (creator5.cfg)
   * @param {import('./kilnboard.js').KilnBoard | import('./wasmboard.js').WasmBoard} [o.heater]  the heater board (dock and grip switches):
   *   without it, no tool changer
   * @param {number[][]} [o.docks]  the carriage's X, Y at each tool's dock
   * @param {import('./wasmboard.js').WasmBoard} [o.level]  the level board: the alignment bowl's sensor (c5sense.js)
   * @param {{noGrip?: boolean, missing?: number[], dirty?: number[], side?: (number[]|null)[], carriage?: number[], belts?: number, nozzleOut?: number[], stuck?: number[], runout?: number[], heaterDead?: (number|string)[], heaterStuck?: (number|string)[], sensorOpen?: (number|string)[], sensorLoose?: (number|string)[]}} [o.faults]  faults to test with, also changed later in `faults`
   *   (docs/failure-modes.md; heaters and sensors: thermal.js; nozzleOut: the nozzle unit pulled out, its heater and thermistor with it; stuck, runout: those tools' filament)
   *   (dirty, side, belts: c5sense.js; carriage: put back [x, y] mm off, so X and Y home that far from before)
   * @param {boolean} [o.forward]  keep the toolhead board's events for takeEboardEvents()
   * @param {{ update(): void }} [o.thermal]  the heaters, for boards that don't model them (thermal.js)
   * @param {boolean} [o.wear]  printing leaves plastic on a nozzle's tip, until it is wiped by hand
   * @param {boolean} [o.probe]  drive the toolhead's probe frequency (boards with Kiln's frequency counter)
   * @param {boolean} [o.path]  keep the head's path and filament for takePath() (needs the heater board:
   *   the extruder's steps are counted with the tool changer's), and its last seconds for recentMotion()
   */
  constructor({ main, eboard, heater, level, wear = false, origin = [155, 130, 10], rd = { a: 40.318, b: 40.484, z: 8 / 2.4 },
                docks = DOCKS.map((d) => [...d]), faults = {}, forward = false, thermal, probe = false, path = false }) {
    this.thermal = thermal;
    this.probe = probe;
    this.forward = forward;
    this.forwarded = [];
    this.path = path ? new HeadPath() : null;
    this.recent = path ? new RecentMotion() : null;
    this.main = main;
    this.eboard = eboard;
    this.heater = heater;
    this.origin = origin;
    this.rd = rd;
    this.switches = { x: null, y: null };
    // the tool changer: carriage positions at the four docks (the first
    // unit's, docs/creator5/stock-klipper.md), each tool in its dock
    this.docks = docks;
    this.tools = docks.map(() => ({ held: false, released: null, usedAt: 0 }));
    // faults to test with: noGrip (closing the grip takes no tool),
    // missing: [n...] (those docks are empty)
    this.faults = { noGrip: false, missing: [], ...faults };
    if (thermal) thermal.faults = this.faults;
    this.wear = wear;
    this.handNote = ''; // why the last thing asked of hand() didn't work
    this.sense = new C5Sense({ main, eboard, level, faults: this.faults });
    this.grip = { mm: 0, dir: 1 };
    this.extruder = { mm: 0, dir: 1, at: 0 };
    // each tool's filament, and its motion sensor: mm the wheel moved, its level
    this.filaments = docks.map((_, i) => new C5Filament(SPOOLS[i] ?? SPOOLS[0]));
    this.wheels = docks.map(() => ({ mm: 0, at: 0, level: 0 }));
    this.plastic = 0; // mm of filament out of the nozzles, all told
    this.updates = 0;
    this.log = [];
    this.collisions = [];
    this._last = null;
    this._colliding = null;
  }

  // What the carriage at (x, y) hits now, or null (c5docks.js)
  _collision(x, y) {
    return collision(x, y, {
      held: this.heldTool(),
      docked: this.tools.map((t, i) => !t.held && !this.faults.missing.includes(i)),
      docks: this.docks,
    });
  }

  // Check the path from the last sampled position, so a fast move can't
  // skip over a dock between two samples
  _checkCollisions(x, y) {
    const last = this._last || [x, y];
    this._last = [x, y];
    const steps = Math.max(1, Math.ceil(Math.hypot(x - last[0], y - last[1]) / SWEEP_MM));
    for (let k = 1; k <= steps; k++) {
      const px = last[0] + ((x - last[0]) * k) / steps, py = last[1] + ((y - last[1]) * k) / steps;
      const what = this._collision(px, py);
      if (what && what !== this._colliding) {
        const msg = `COLLISION at X ${px.toFixed(1)} Y ${py.toFixed(1)}: ${what}`;
        this.collisions.push(msg);
        this.log.push(msg);
      }
      this._colliding = what;
      if (what) break;
    }
  }

  // The toolhead board's outputs since the last update: the grip motor's
  // steps. (This reads the toolhead board's event ring: its only reader.)
  _gripSteps() {
    for (const [, type, port, index, value] of this._eboardEvents()) {
      if (type !== EV_GPIO_LEVEL) continue;
      if (port === GRIP_DIR.port && index === GRIP_DIR.pin) this.grip.dir = value ? 1 : -1;
      else if (port === GRIP_STEP.port && index === GRIP_STEP.pin && value) {
        this.grip.mm += this.grip.dir * GRIP_MM_PER_STEP;
      } else if (port === E_DIR.port && index === E_DIR.pin) this.extruder.dir = value ? 1 : -1;
      else if (port === E_STEP.port && index === E_STEP.pin) {
        // a step on each edge: its TMC2209 with Klipper's optimized steps
        this.extruder.mm += this.extruder.dir * E_MM_PER_STEP;
      }
    }
  }

  // The toolhead board's events since the last update, kept for whoever
  // else wants them (the page: the extruder's steps), as the world is
  // their only reader
  _eboardEvents() {
    const evs = this.eboard.readEvents();
    if (this.forward) {
      for (const e of evs) this.forwarded.push(e);
      if (this.forwarded.length > 200000) this.forwarded.splice(0, this.forwarded.length - 200000);
    }
    return evs;
  }

  /** The toolhead board's events since the last call (forward: true) */
  takeEboardEvents() {
    return this.forwarded.splice(0);
  }

  _atDock(i, x, y) {
    const [dx, dy] = this.docks[i];
    return Math.abs(x - dx) < AT_DOCK_MM && Math.abs(y - dy) < AT_DOCK_MM;
  }

  // Tools follow the grip: closing it at a dock takes that dock's tool,
  // opening it at a dock leaves the held tool there
  _toolChanger(x, y) {
    if (!this.heater) {
      this._eboardEvents();
      return;
    }
    this._gripSteps();
    const closed = this.grip.mm > GRIP_CLOSED_MM;
    this.tools.forEach((t, i) => {
      const atDock = this._atDock(i, x, y);
      const missing = this.faults.missing.includes(i);
      if (!t.held && closed && atDock && t.released !== true && !this.faults.noGrip && !missing) {
        t.held = true;
        t.usedAt = this.extruder.mm;
        this.log.push(`T${i} gripped at its dock`);
      } else if (t.held && !closed && atDock) {
        t.held = false;
        t.released = true; // grip switch stays closed until the carriage leaves
        if (this.wear && this.extruder.mm - t.usedAt > DIRT_AFTER_MM) this._dirt()[i] = DIRT_MM;
        this.log.push(`T${i} released in its dock`);
      }
      if (t.released && !atDock) t.released = null;
      if (t.held && !closed && !atDock) {
        // the grip opened away from the docks: the tool would fall
        t.held = false;
        this.log.push(`T${i} DROPPED: grip opened at ${x.toFixed(1)}, ${y.toFixed(1)}`);
      }
      const inDock = (!t.held || atDock) && !missing;
      const gripped = t.held || t.released === true;
      this._set(`dock${i}`, this.heater, DOCK_SWITCH[i], inDock);
      this._set(`grip${i}`, this.heater, GRIP_SWITCH[i], gripped);
      if (this.faults.runout?.includes(i)) this.filaments[i].runOut();
      this._set(`filament${i}`, this.heater, FILAMENT[i], this.filaments[i].atSwitch);
    });
    this._set('gripEnd', this.eboard, GRIP_ENDSTOP, this.grip.mm <= 0);
    // the held tool's filament moves with the motor, and its motion sensor's
    // wheel with the filament; a tangle (stuck) holds both
    const e = this.extruder, held = this.heldTool(), turned = e.mm - e.at;
    e.at = e.mm;
    if (held < 0 || !turned || this.faults.stuck?.includes(held)) return;
    const f = this.filaments[held], before = f.out, w = this.wheels[held];
    w.mm += f.extrude(turned, this.thermal ? this.thermal.temps().hotends[held] : 210);
    this.plastic += f.out - before;
    while (Math.abs(w.mm - w.at) >= ENCODER_MM) {
      w.at += Math.sign(w.mm - w.at) * ENCODER_MM;
      w.level ^= 1;
      this.heater.setInput(ENCODER[held].port, ENCODER[held].pin, w.level);
    }
  }

  /** The build plate on the bed, or taken off (the alignment bowl is under it) */
  setPlate(on) {
    this.sense.plate = !!on;
  }

  _dirt() {
    this.faults.dirty ??= this.tools.map(() => 0);
    return this.faults.dirty;
  }

  /**
   * Somebody's hands on tool i: 'take' it off its dock, put it 'back';
   * in the hand: 'wipe' its nozzle, pull the nozzle 'out', push it 'in';
   * anywhere, with the lever on its side: 'cut' the filament, 'pull' it out,
   * 'feed' it spool's (c5filament.js); 'smear' plastic on its nozzle, wherever it is
   * @param {string} what
   * @param {number} i
   * @param {{color: number, type: string} | null} [spool]
   * @returns {boolean} done; if not, handNote says why
   */
  hand(what, i, spool = null) {
    const f = this.faults, t = this.tools[i];
    const inHand = f.missing.includes(i);
    const out = !!f.nozzleOut?.includes(i);
    const no = (why) => { this.handNote = why; return false; };
    if (!t) return no('No such toolhead.');
    if (what === 'feed' && !t.held && !inHand) {
      // (the printer's owner)
      return no('In its dock the tube bends too sharply: the filament does not go in. Take the toolhead off its dock first.');
    }
    if (what === 'cut' || what === 'pull' || what === 'feed') {
      const done = this.filaments[i].hand(what, this.thermal?.temps().hotends[i] ?? 25, spool);
      if (done && what === 'feed') f.runout = f.runout?.filter((n) => n !== i);
      return no(this.filaments[i].note) || done;
    }
    if (what === 'smear') {
      if (out) return no('Its nozzle is out.');
      this._dirt()[i] = DIRT_MM;
      (f.side ??= this.tools.map(() => null))[i] = [...SMEAR];
      this.handNote = '';
      return true;
    }
    if (what === 'take') {
      if (inHand) return no('You have it already.');
      if (t.held || t.released) return no('The carriage holds it.');
      f.missing = [...f.missing, i];
    } else if (!inHand) {
      return no('Take it off its dock first.');
    } else if (what === 'back') {
      f.missing = f.missing.filter((n) => n !== i);
    } else if (what === 'wipe') {
      if (out) return no('Its nozzle is out.');
      const c = this.thermal?.temps().hotends[i] ?? 0;
      if (c < WIPE_C) return no(`At ${Math.round(c)} °C the plastic is hard: it comes off only while the nozzle is hot.`);
      this._dirt()[i] = 0;
      if (f.side) f.side[i] = null;
    } else if (what === 'out' && !out) {
      if (!this.filaments[i].pullNozzle()) return no(this.filaments[i].note);
      f.nozzleOut = [...(f.nozzleOut ?? []), i];
    } else if (what === 'in' && out) {
      f.nozzleOut = f.nozzleOut.filter((n) => n !== i);
    } else {
      return no('');
    }
    this.handNote = '';
    return true;
  }

  /** For the page: the tools in somebody's hand, nozzles out, plastic on the nozzles (mm), temperatures (C) */
  hands() {
    const f = this.faults;
    return {
      inHand: [...f.missing], nozzleOut: [...(f.nozzleOut ?? [])], dirty: this.tools.map((_, i) => f.dirty?.[i] || f.side?.[i]?.[0] || 0),
      temps: this.thermal ? this.thermal.temps().hotends.slice() : [], note: this.handNote,
      filaments: this.filaments.map((x) => x.state()),
    };
  }

  /** The tool on the carriage (0-3), or -1 */
  heldTool() {
    return this.tools.findIndex((t) => t.held);
  }

  /** The head (x, y) and the bed's height (z), in mm */
  position() {
    // CoreXY: stepper_x is motor A (a = x + y), stepper_y motor B
    // (b = x - y, its dir inverted in the config), as the 3D view has it
    const [ta, tb, tz] = this.main.motorAngles();
    const a = (ta / TAU) * this.rd.a;
    const b = (-tb / TAU) * this.rd.b;
    const z = (tz / TAU) * this.rd.z;
    return [this.origin[0] + (a + b) / 2, this.origin[1] + (a - b) / 2, this.origin[2] + z];
  }

  _set(name, board, sw, pressed) {
    // on change, and now and then anyway (a board's reset sets its inputs
    // back to their power-on levels)
    if (this.switches[name] === pressed && this.updates % 64) return;
    this.switches[name] = pressed;
    board.setInput(sw.port, sw.pin, pressed ? sw.pressed : 1 - sw.pressed);
  }

  /** Bring the boards' inputs up to the head's position */
  update() {
    this.updates++;
    const [x, y] = this.position();
    const [cx, cy] = this.faults.carriage ?? [0, 0];
    this._set('x', this.main, X_SWITCH, x <= cx);
    this._set('y', this.eboard, Y_SWITCH, y <= cy);
    if (this.probe) {
      // the pin pushed in by the bed's surface under it
      const [hx, hy, hz] = this.position();
      const push = Math.max(0, this.sense.surface(hx, hy, bedSurface(hx + PIN_OFFSET[0], hy + PIN_OFFSET[1])) - hz);
      this.eboard.setFrequency(PROBE_REST_HZ + Math.min(PROBE_MAX_HZ, push * PROBE_HZ_PER_MM));
    }
    this.thermal?.update();
    this._toolChanger(x, y);
    this.sense.update(this.main.parkTime() / 1e9, x, y, this.position()[2], this.heldTool());
    if (this.heater) this._checkCollisions(x, y);
    if (this.path) {
      const [, , z] = this.position();
      const t = this.main.parkTime() / 1e9;
      // lines where plastic comes out, in its color (the page: emuprinter.ts)
      const held = this.heldTool();
      this.path.add(t, x, y, z, this.plastic, held < 0 ? 0 : this.filaments[held].color);
      this.recent.add(t, x, y);
    }
  }

  /** The head's last `seconds` (path: true), every step: [t s, x, y] */
  recentMotion(seconds) {
    return this.recent ? this.recent.last(seconds) : [];
  }

  /** The head's path since the last call (path: true): [t s, x, y, z, filament mm] corners */
  takePath() {
    return this.path ? this.path.take() : [];
  }
}
