// SPDX-License-Identifier: GPL-3.0-or-later
// The Flashforge AD5X around its three boards (main, toolhead, IFS), all
// of them Klipper's MCU code (WasmBoard): the motors turn by the boards'
// step pins, and from where that puts the head, the bed and the four
// strands of filament come the switches, the bed probe, the sensors and
// the heaters. The lockstep host calls update() before it lets the boards
// run on. Pins and scales: Kiln OS klipper/ad5x/ad5x.cfg and
// generic-flashforge-ifs.cfg.
//
// What is measured on a real AD5X and what is assumed is said at each
// number.
//
// Copyright (C) 2026  Hunter Laux

import { HeadPath, RecentMotion } from './headpath.js';
import { HOTEND, Node2, ntcLevel } from './thermal.js';

const EV_GPIO_LEVEL = 1;
const TAU = Math.PI * 2;
const pin = (name) => ({ port: name.charCodeAt(1) - 65, pin: +name.slice(2) });
const key = (port, p) => port * 16 + p;

// Motors: mm per step with the config's microsteps and rotation_distance.
// `up`: the direction pin's level for a positive move (a "!" in dir_pin
// turns it round)
const MOTORS = {
  main: {
    a: { step: 'PB13', dir: 'PB12', up: 1, mm: 40 / 3200 }, // stepper_x (corexy: x + y)
    b: { step: 'PC4', dir: 'PA7', up: 1, mm: 40 / 3200 }, // stepper_y (x - y)
    z: { step: 'PC7', dir: 'PC8', up: 1, mm: 8 / 3200 }, // the bed, down is positive
  },
  eboard: {
    e: { step: 'PB14', dir: 'PB15', up: 0, mm: 4.39185 / 3200 },
  },
  ifs: {
    // 8 microsteps; the real gear feeds about 4.77 mm a turn (Kiln's Happy
    // Hare plugin, mean of four slots measured), its Klipper config says 4.5
    feeder: { step: 'PA0', dir: 'PA1', up: 0, turns: 1 / 1600, enable: 'PA5', on: 0 },
    selector: { step: 'PA7', dir: 'PA6', up: 0, mm: 4 / 1600, enable: 'PB1', on: 0 },
  },
};
export const GEAR_MM_PER_TURN = 4.774;

// End switches, all at the far end (position_endstop 220): X on the
// toolhead board (!eboard:PA15), Y on the main board (!PC12), Z at the
// bottom (PD2, not inverted)
const X_SWITCH = { ...pin('PA15'), pressed: 0 };
const Y_SWITCH = { ...pin('PC12'), pressed: 0 };
const Z_SWITCH = { ...pin('PD2'), pressed: 1 };
const SWITCH_AT = 220;
// How far the head and bed can go before the frame stops them (assumed a
// little past Klipper's position_min/max): past it is a crash
const TRAVEL = { x: [-6, 226], y: [-10, 233], z: [-1.5, 222] };

// The bed's strain gauges: the weighing board pulls the probe pin (!PB3)
// low when the nozzle presses the bed. [probe] z_offset -0.25: the bed has
// given 0.25 mm by then
const PROBE = { ...pin('PB3'), pressed: 0 };
const PROBE_AT = 0.25;
const GRAMS_PER_MM = 1600; // the bed's stiffness: about 400 g at the trigger (assumed)
const COUNTS_PER_GRAM = 56; // [ad5x_weight] counts_per_gram

// The IFS. Its cam grips one slot at a time: slot n at (n - 1) x 10.24 mm
// of selector travel, 40.96 mm a turn (measured), nothing half a slot
// further on (release, 5.12). The home switch (^!PB9, pressed low) closes
// where slot 1 is (its width assumed)
const SLOT_MM = 10.24, CAM_MM = 4 * SLOT_MM, GRIP_WITHIN = 2.6;
const CAM_SWITCH = { ...pin('PB9'), pressed: 0 };
const CAM_SWITCH_MM = 3;
const INLET = ['PC0', 'PC2', 'PB12', 'PB14'].map(pin);
const WHEEL = ['PC1', 'PC3', 'PB13', 'PB15'].map(pin);
// Sensor levels as fractions of full scale: the inlet and toolhead
// sensors read about 0.6 empty, below 0.3 with filament (Kiln's
// thresholds 0.22/0.30 and 0.72/0.76); the wheels a wave of 0.505 to
// 0.835, one per 10.526 mm (measured on slot 1)
const EMPTY = 0.6, FILAMENT = 0.12;
const WHEEL_MM = 10.526, wheelLevel = (mm) => 0.67 + 0.165 * Math.sin((TAU * mm) / WHEEL_MM);

// Along a strand's way, mm from the IFS's gear (0): the inlet sensor and
// the wheel just before it, the tube to the 4-to-1, the toolhead's
// sensor, the extruder's gears, the cutter's blade, the nozzle. The tube
// is about 600 mm and cut to length per slot (its four lengths assumed);
// sensor to nozzle 85, extruder to nozzle 72, blade 42 above the nozzle
// (Happy Hare plugin's measured values); the 4-to-1 30 mm before the
// sensor (assumed)
const TUBE = [600, 615, 590, 605];
const AT = { inlet: -30, wheel: -15, combiner: -30, sensor: 0, extruder: 13, blade: 43, nozzle: 85 };
const HEAD_SENSOR = pin('PA3'), CUT_SENSOR = pin('PA2');
// The cutter: its lever meets the frame at the left front (_AD5X_UNIT's
// offsets 0: struck at X -2.5, Y -7.5)
const CUT_X = -1.5, CUT_Y = -4;
const BITE_MM = 0.3; // a tip this close to the extruder's gears is taken (assumed)
const MELT_C = 170; // below this nothing comes out

// The bed heater: 220 x 220 mm; the ratios are the Creator 5's fit
// (thermal.js) for a smaller plate (assumed: not fitted to an AD5X's logs)
const AD5X_BED = { watts: 550, c1: 720, c2: 1.5, coupling: 3.0, loss: 0.95 };

/** The plate's height at (x, y) mm: a plate is never flat (a tilt and a bowl, assumed) */
export function bedSurface(x, y) {
  const u = (x - 110) / 110, v = (y - 110) / 110;
  return 0.05 * u - 0.04 * v + 0.07 * (u * u + v * v) - 0.05;
}

/** One motor: where it is, from its pins' edges */
class Motor {
  constructor(o) {
    Object.assign(this, o);
    this.at = 0;
    this.sign = 1;
    this.level = 0;
    this.enabled = !o.enable;
  }
}

/** One strand: `tip` and `tail` mm from the IFS's gear, forward positive; null: no spool */
class Strand {
  constructor(slot, tip, length) {
    this.slot = slot;
    this.tip = tip;
    this.length = length; // left on the spool and in the tube, from the tip back
    this.held = false; // between the extruder's gears
  }
  get tail() { return this.tip - this.length; }
  covers(at) { return this.tip >= at && this.tail < at; }
}

/** The IFS and the filament's way to the nozzle */
export class Filament {
  constructor({ log, spools = [true, true, true, true], length = 300000 } = {}) {
    this.log = log;
    this.strands = spools.map((there, i) => (there ? new Strand(i, -5, length) : null));
    // after a runout: the end of the old strand, ahead of the new spool's
    this.ends = spools.map(() => null);
    this.wheels = [0, 0, 0, 0]; // mm each slot's wheel has turned
    this.pieces = []; // cut off below the blade: [{slot, mm, from}], nozzle first
    this.printed = [0, 0, 0, 0]; // mm out of the nozzle, per slot
    this.out = 0; // all slots together
    this.last = null; // the slot whose plastic came out last
    this.slipped = { gear: 0, extruder: 0 }; // turned without moving filament (mm)
    this.pushed = 0; // the gear against the extruder's gears
    this.cuts = 0;
    this.blocked = [false, false, false, false]; // faults: a slot that doesn't move
  }

  at(slot, name) {
    return name === 'inlet' || name === 'wheel' ? AT[name] : TUBE[slot] + AT[name];
  }

  /** Every strand there is, the old ends first */
  all() {
    return [...this.ends, ...this.strands].filter(Boolean);
  }

  /** The slot's strand at `name` (its inlet, its wheel ...), or null */
  over(slot, name) {
    const at = this.at(slot, name);
    return this.all().find((s) => s.slot === slot && s.covers(at)) ?? null;
  }

  /** For the view: each strand's tip (null: no spool), what its spool has given, its tube (mm) */
  state() {
    return { tips: this.strands.map((s) => s && s.tip), used: [...this.wheels], tubes: TUBE };
  }

  /** The strand in the toolhead (its sensor sees it), or null */
  inHead() {
    return this.all().find((s) => s.covers(this.at(s.slot, 'sensor'))) ?? null;
  }

  /** The strand the extruder's gears hold, or null */
  inExtruder() {
    return this.all().find((s) => s.held && s.covers(this.at(s.slot, 'extruder'))) ?? null;
  }

  // How far strand s can go forward: the 4-to-1 while another strand is in
  // it, the plastic left in the hotend, the nozzle
  _room(s) {
    const end = this.ends[s.slot];
    if (end && end !== s) return Math.max(0, end.tail - s.tip);
    const other = this.all().some((o) => o.slot !== s.slot && o.tip > this.at(o.slot, 'combiner'));
    if (other) return Math.max(0, this.at(s.slot, 'combiner') - s.tip);
    // The extruder's gears, standing still, stop a tip pushed against them
    if (!s.held) return Math.max(0, this.at(s.slot, 'extruder') - s.tip);
    const below = this.pieces.reduce((mm, p) => mm + p.mm, 0);
    return Math.max(0, this.at(s.slot, 'nozzle') - below - s.tip);
  }

  _move(s, mm) {
    s.tip += mm;
    this._wheel(s, mm);
    if (s === this.ends[s.slot]) this._push(s.slot);
    if (s.tip < this.at(s.slot, 'extruder')) s.held = false;
  }

  // Someone pushes the new spool in behind the old end, as far as the gear
  _push(slot) {
    const s = this.strands[slot], end = this.ends[slot];
    if (s && end && s.tip < 0) this._move(s, Math.max(0, Math.min(0, end.tail) - s.tip));
  }

  // Its magnet wheel turns while a strand lies on it
  _wheel(s, mm) {
    if (s.covers(AT.wheel)) this.wheels[s.slot] += mm;
  }

  /** The IFS's gear turns by `mm` with the cam at slot (0-3; -1: none gripped) */
  gear(slot, mm) {
    if (slot < 0) return;
    const end = this.ends[slot];
    const s = end?.covers(0) ? end : this.strands[slot];
    if (!s || !s.covers(0) && !(s.tip > -12 && s.tip <= 0 && mm > 0) || this.blocked[slot]) {
      this.slipped.gear += Math.abs(mm);
      return;
    }
    if (this.inExtruder() === s) {
      // both motors hold it: the extruder decides where it is, the gear
      // may only lead or lag by the slack in the tube
      this.pushed = Math.max(-15, Math.min(15, this.pushed + mm));
      return;
    }
    const go = mm > 0 ? Math.min(mm, this._room(s)) : mm;
    this.slipped.gear += Math.abs(mm - go);
    this._move(s, go);
    if (s.tip < -200) {
      this.log(`slot ${slot + 1}: pulled out of the IFS`);
      this[s === end ? 'ends' : 'strands'][slot] = null;
    }
  }

  // An old end past the extruder's gears: nothing holds it, it lies over
  // the nozzle and the next strand pushes it out
  _loose() {
    for (const s of this.ends) {
      if (s && s.tail >= this.at(s.slot, 'extruder')) {
        const below = this.pieces.reduce((mm, p) => mm + p.mm, 0);
        this.pieces.push({ slot: s.slot, mm: this.at(s.slot, 'nozzle') - below - s.tail });
        this.ends[s.slot] = null;
      }
    }
  }

  /** The extruder turns by `mm`; `hot`: plastic can come out */
  extrude(mm, hot) {
    // turning forward they take a tip that touches them
    if (mm > 0) {
      this._loose();
      for (const o of this.all()) {
        if (!o.held && Math.abs(o.tip - this.at(o.slot, 'extruder')) < BITE_MM) {
          o.held = true;
          o.tip = Math.max(o.tip, this.at(o.slot, 'extruder'));
          this.pushed = 0;
        }
      }
    }
    const s = this.inExtruder();
    if (!s) {
      this.slipped.extruder += Math.abs(mm);
      return;
    }
    if (mm < 0) {
      this._move(s, mm);
      this.pushed -= mm;
      return;
    }
    const free = Math.min(mm, this._room(s));
    this._move(s, free);
    this.pushed -= free;
    let out = mm - free;
    if (out <= 0) return;
    if (!hot) {
      this.slipped.extruder += out;
      return;
    }
    while (out > 1e-9) {
      const p = this.pieces[0];
      if (!p) break;
      const take = Math.min(out, p.mm);
      p.mm -= take;
      out -= take;
      this._out(p.slot, take);
      this._move(s, take);
      if (p.mm <= 1e-9) this.pieces.shift();
    }
    if (out > 0) {
      // the strand itself comes out: its tip stays at the nozzle
      s.length -= out;
      this._wheel(s, out);
      if (s === this.ends[s.slot]) this._push(s.slot);
      this._out(s.slot, out);
    }
  }

  _out(slot, mm) {
    this.out += mm;
    this.printed[slot] += mm;
    this.last = slot;
  }

  /** The cutter's lever pressed: what is below the blade comes off */
  cut() {
    const s = this.all().find((o) => o.tip > this.at(o.slot, 'blade'));
    this.cuts++;
    if (!s) {
      this.log('cutter: nothing to cut');
      return;
    }
    const mm = s.tip - this.at(s.slot, 'blade');
    this.pieces.push({ slot: s.slot, mm });
    s.tip -= mm;
    s.length -= mm;
    this.log(`cutter: slot ${s.slot + 1}, ${mm.toFixed(1)} mm left below the blade`);
  }

  /** A spool put in by hand, its end at the gear; or taken out (length 0).
   *  What a spool that ran out left in the tube stays there */
  insert(slot, length = 300000) {
    const old = this.strands[slot];
    if (old && old.tail > -200) this.ends[slot] = old;
    this._loose();
    this.strands[slot] = length ? new Strand(slot, Math.min(-5, this.ends[slot]?.tail ?? -5), length) : null;
  }
}

export class AD5XWorld {
  /**
   * @param {object} o
   * @param {import('./wasmboard.js').WasmBoard} o.main
   * @param {import('./wasmboard.js').WasmBoard} o.eboard
   * @param {import('./wasmboard.js').WasmBoard} o.ifs
   * @param {number[]} [o.origin]  head and bed at power-on (mm): the firmware can't know
   * @param {boolean[]} [o.spools]  which slots have a spool in
   * @param {boolean} [o.bothEdges]  a step on each edge of the step pin (TMC2209 with Klipper's optimized steps)
   * @param {boolean} [o.path]  keep the head's path for takePath()
   */
  constructor({ main, eboard, ifs, origin = [110, 110, 100], spools, bothEdges = true, path = false }) {
    this.boards = { main, eboard, ifs };
    this.origin = origin;
    this.bothEdges = bothEdges;
    this.log = [];
    this.collisions = [];
    this.filament = new Filament({ log: (s) => this.log.push(s), spools });
    // (the extruder's step is 0.0014 mm: a looser fit, or each step bends the line)
    this.path = path ? new HeadPath(0.1) : null;
    this.recent = path ? new RecentMotion() : null;
    this.motors = {};
    this.pins = {};
    for (const [b, set] of Object.entries(MOTORS)) {
      const at = (this.pins[b] = new Map());
      for (const [n, o] of Object.entries(set)) {
        const m = (this.motors[n] = new Motor(o));
        const s = pin(o.step), d = pin(o.dir);
        at.set(key(s.port, s.pin), (v) => this._step(n, m, v));
        at.set(key(d.port, d.pin), (v) => { m.sign = v === o.up ? 1 : -1; });
        if (o.enable) {
          const e = pin(o.enable);
          at.set(key(e.port, e.pin), (v) => { m.enabled = v === o.on; });
        }
      }
    }
    // the heaters (their outputs) and thermistors
    this.hotend = { node: new Node2(HOTEND), on: 0, power: 0, sensor: pin('PA0') };
    this.bed = { node: new Node2(AD5X_BED), on: 0, sensor: pin('PA0') };
    const h = pin('PA8'), p = pin('PB7'), bh = pin('PB9');
    this.pins.eboard.set(key(h.port, h.pin), (v) => { this.hotend.on = v; });
    this.pins.eboard.set(key(p.port, p.pin), (v) => { this.hotend.power = v; });
    this.pins.main.set(key(bh.port, bh.pin), (v) => { this.bed.on = v; });
    this.t = { main: 0, eboard: 0, ifs: 0 };
    this.tare = 0;
    this.wasCutting = false;
    this.levels = {};
    this.updates = 0;
    this.update();
  }

  _step(name, m, level) {
    const edge = level !== m.level;
    m.level = level;
    if (!edge || (!this.bothEdges && !level) || !m.enabled) return;
    const d = m.sign;
    if (name === 'feeder') this.filament.gear(this.gripped(), d * m.turns * GEAR_MM_PER_TURN);
    else {
      m.at += d * m.mm;
      if (name === 'e') this.filament.extrude(d * m.mm, this.hotend.node.temp > MELT_C);
    }
  }

  // A board's events in time order: the heaters run up to each change
  _events(b) {
    const board = this.boards[b], at = this.pins[b];
    for (const [t, type, port, p, value] of board.readEvents()) {
      if (type !== EV_GPIO_LEVEL) continue;
      this._heat(b, t);
      at.get(key(port, p))?.(value);
    }
    this._heat(b, board.parkTime() / 1e9);
  }

  _heat(b, to) {
    const dt = to - this.t[b];
    if (dt <= 0) return;
    if (b === 'eboard') this.hotend.node.advance(dt, this.hotend.on && this.hotend.power);
    else if (b === 'main') this.bed.node.advance(dt, this.bed.on);
    this.t[b] = to;
  }

  /** The head (x, y) and the bed below the nozzle (z), mm */
  position() {
    const { a, b, z } = this.motors;
    return [this.origin[0] + (a.at + b.at) / 2, this.origin[1] + (a.at - b.at) / 2, this.origin[2] + z.at];
  }

  /** The slot (0-3) the IFS's cam grips, or -1 */
  gripped() {
    const cam = (((this.motors.selector.at + (this.camAt ?? 7.5)) % CAM_MM) + CAM_MM) % CAM_MM;
    const slot = Math.round(cam / SLOT_MM) % 4;
    const off = Math.abs(cam - Math.round(cam / SLOT_MM) * SLOT_MM);
    return off <= GRIP_WITHIN ? slot : -1;
  }

  temps() {
    return { hotend: this.hotend.node.temp, bed: this.bed.node.temp };
  }

  /** The nozzle's push on the bed, mm */
  press() {
    const [x, y, z] = this.position();
    return Math.max(0, bedSurface(x, y) - z);
  }

  /** The bed's weighing board (/dev/ttyS7): its answer to one line */
  weigh(line) {
    const raw = Math.round(8596000 + this.press() * GRAMS_PER_MM * COUNTS_PER_GRAM);
    if (line === 'H1') {
      this.tare = raw;
      return 'command H1 ok. tare\r\n';
    }
    if (line === 'H7') {
      return `command H7 ok. ${raw} ${Math.round((raw - this.tare) / COUNTS_PER_GRAM)} g \r\n`;
    }
    return `command ${line} ok. \r\n`;
  }

  _set(name, board, sw, pressed) {
    if (this.levels[name] === pressed && this.updates % 64) return;
    this.levels[name] = pressed;
    board.setInput(sw.port, sw.pin, pressed ? sw.pressed : 1 - sw.pressed);
  }

  _analog(name, board, p, level) {
    const v = Math.round(level * 65535);
    if (this.levels[name] === v && this.updates % 64) return;
    this.levels[name] = v;
    board.setAnalog(p.port, p.pin, v);
  }

  /** Bring the boards' inputs up to where everything is */
  update() {
    this.updates++;
    for (const b of ['main', 'eboard', 'ifs']) this._events(b);
    const { main, eboard, ifs } = this.boards;
    const [x, y, z] = this.position();
    this._set('x', eboard, X_SWITCH, x >= SWITCH_AT);
    this._set('y', main, Y_SWITCH, y >= SWITCH_AT);
    this._set('z', main, Z_SWITCH, z >= SWITCH_AT);
    this._set('probe', main, PROBE, this.press() >= PROBE_AT);
    this._crash(x, y, z);
    // the cutter: its lever pressed against the frame, once per visit
    const cutting = x <= CUT_X && y <= CUT_Y;
    if (cutting && !this.wasCutting) this.filament.cut();
    this.wasCutting = cutting;
    // the IFS
    const f = this.filament;
    const cam = (((this.motors.selector.at + (this.camAt ?? 7.5)) % CAM_MM) + CAM_MM) % CAM_MM;
    this._set('cam', ifs, CAM_SWITCH, cam < CAM_SWITCH_MM);
    for (let i = 0; i < 4; i++) {
      this._analog(`inlet${i}`, ifs, INLET[i], f.over(i, 'inlet') ? FILAMENT : EMPTY);
      this._analog(`wheel${i}`, ifs, WHEEL[i], wheelLevel(f.wheels[i]));
    }
    this._analog('head', eboard, HEAD_SENSOR, f.inHead() ? FILAMENT : EMPTY);
    this._analog('cut', eboard, CUT_SENSOR, cutting ? FILAMENT : EMPTY);
    this._analog('nozzleT', eboard, this.hotend.sensor, ntcLevel(this.hotend.node.temp) / 65535);
    this._analog('bedT', main, this.bed.sensor, ntcLevel(this.bed.node.temp) / 65535);
    if (this.path) {
      const t = main.parkTime() / 1e9;
      // the plastic that has come out, and whose it is (a printed line's color)
      this.path.add(t, x, y, z, f.out, f.last ?? 0);
      this.recent.add(t, x, y);
    }
  }

  _crash(x, y, z) {
    for (const [n, v] of [['x', x], ['y', y], ['z', z]]) {
      const [lo, hi] = TRAVEL[n], bad = v < lo || v > hi;
      if (bad && !this.levels[`crash-${n}`]) {
        const msg = `CRASH: ${n.toUpperCase()} at ${v.toFixed(1)}, the frame ends at ${v < lo ? lo : hi}`;
        this.collisions.push(msg);
        this.log.push(msg);
      }
      this.levels[`crash-${n}`] = bad;
    }
  }

  /** The motors' angles (rad): A, B, Z */
  angles() {
    const { a, b, z } = this.motors;
    return [(a.at / 40) * TAU, (b.at / 40) * TAU, (z.at / 8) * TAU];
  }

  recentMotion(seconds) { return this.recent ? this.recent.last(seconds) : []; }

  takePath() { return this.path ? this.path.take() : []; }
}

