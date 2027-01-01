// SPDX-License-Identifier: GPL-3.0-or-later
// What the Creator 5's calibrations measure, around its simulated boards:
//
//  - the tool alignment bowl under the build plate, on the level board's
//    frequency counter (creator5_tool_align.py);
//  - the toolhead's accelerometer (sim_lis2dw.c): how the head shakes
//    behind the motors (sim_shake.c on the main board), with each motor's
//    own ripple.
//
// The numbers are the tested printer's (Kiln OS docs/creator5: tool-
// alignment.md, stepglue.md section 12, creator5.cfg), where a line doesn't
// say otherwise. Faults to test with (C5World's `faults`): dirty: [mm, ...]
// (filament on a nozzle's tip), side: [[mm, degrees], ...] (on its side,
// toward that direction from +X), carriage: [x, y] (put back that far off),
// belts: 0.7 (looser: the resonance at that share), plus the plate left on.
//
// Copyright (C) 2026  Hunter Laux

import { RIPPLE } from './c5ripple.js';

// The bowl: a cup on a sprung cross in a cutout of the bed. Its center where
// the carriage stands when T0's nozzle, or the probe pin, is over it (the
// factory's second run); its floor below the bare bed; its rim
export const BOWL = {
  nozzle: [15.313, 213.565], pin: [28.067, 213.872],
  floor: 1.808, rim: 7.05, wall: 1.6, // the wall's height over the floor: assumed
  cutout: 16, // mm around the center: open bed (assumed)
};
// Each tool from T0, and its nozzle below the pin (the same run)
export const TOOL_XY = [[0, 0], [-0.348, 0.217], [-0.197, -0.087], [-0.133, -0.238]];
export const TOOL_DROP = [2.899, 2.99, 3.04, 2.885];
export const PLATE_MM = 0.9; // the build plate's thickness (assumed)
// Its oscillator: about 1 391 450 Hz at rest; a touch moves it by 2.4 to 24
// kHz, a sideways push toward +X down instead; it settles over a few seconds
const REST_HZ = 1391450, HZ_PER_MM = 40000, MAX_HZ = 24000, CREEP = 0.02, CREEP_S = 1.5, NOISE_HZ = 25;
// The head on its belts: where the input shaper found the resonance (MZV 55
// Hz on both axes; the damping assumed); a tool on the carriage: its mass
const SHAKE_HZ = [55.5, 54.5], DAMPING = 0.08, TOOL_SHARE = 0.96;
// The chip: mm/s^2 a count (lis2dw.py), its noise (assumed), the axes as
// the printer has them (axes_map: -x, z, y)
const MM_S2 = (9.80665 * 1.952) / 4, G_COUNTS = Math.round(9806.65 / MM_S2), NOISE = 45;
const CONTROL_HZ = 2000; // sim_shake.c's samples

// A small noise source of its own: the same run gives the same noise
class Noise {
  constructor(seed) { this.s = seed >>> 0; }
  next() { // about normal, sigma 1
    let v = 0;
    for (let i = 0; i < 4; i++) {
      this.s = (Math.imul(this.s, 1664525) + 1013904223) >>> 0;
      v += this.s / 4294967296 - 0.5;
    }
    return v * 1.732;
  }
}

export class C5Sense {
  constructor({ main, eboard, level, faults }) {
    this.main = main;
    this.eboard = eboard;
    this.level = level;
    this.faults = faults;
    this.plate = true; // the build plate is on
    this.noise = new Noise(5);
    this.creep = 0;
    this.touchAt = 0;
    this.t = null;
    this.held = null;
    this.shakeAt = null; // the last sample's time, us
    RIPPLE.forEach((motor, ch) => motor.forEach((h) => main.setRipple?.(ch, h)));
  }

  /** How far something at (x, y) (the carriage) reaching `drop` below the pin is pressed into the bowl */
  _press(x, y, z, [cx, cy], drop, lumpy = null) {
    const dx = x - cx, dy = y - cy, r = Math.hypot(dx, dy);
    const tip = z - drop; // over the plate's top
    const floor = -(BOWL.floor + PLATE_MM);
    if (r > BOWL.rim + 3) return 0;
    const down = Math.max(0, floor + 0.0008 * r * r - tip);
    // the rim isn't quite a circle (+-0.04 mm), the same way every time
    const rim = BOWL.rim + 0.04 * Math.cos(4 * Math.atan2(dy, dx));
    // plastic on the nozzle's side meets the rim that much earlier there
    const lump = lumpy ? lumpy[0] * Math.max(0, Math.cos(Math.atan2(dy, dx) - lumpy[1] * Math.PI / 180)) ** 2 : 0;
    const side = tip < floor + BOWL.wall ? Math.max(0, r + lump - rim) : 0;
    // a push toward +X lowers the frequency
    return side > 0 && dx > Math.abs(dy) ? -(side * 0.5) - down : down + side;
  }

  /** Is (x, y), where the pin is, over the bowl's cutout? */
  overBowl(x, y) {
    return Math.hypot(x - BOWL.pin[0], y - BOWL.pin[1]) < BOWL.cutout;
  }

  /** What the probe pin meets with the carriage at (x, y): a height over the plate's top (mm) */
  surface(x, y, plate) {
    if (this.plate) return plate;
    if (!this.overBowl(x, y)) return plate - PLATE_MM;
    const r = Math.hypot(x - BOWL.pin[0], y - BOWL.pin[1]);
    return r < BOWL.rim + 1.5 ? -(BOWL.floor + PLATE_MM) : -20;
  }

  /** Bring the sensors up to the head's place: held the tool on the carriage or -1 */
  update(t, x, y, z, held) {
    const dt = this.t === null ? 0 : Math.max(0, t - this.t);
    this.t = t;
    if (this.level) {
      let p = 0;
      if (!this.plate) {
        p = this._press(x, y, z, BOWL.pin, 0);
        if (held >= 0) {
          const [ox, oy] = TOOL_XY[held];
          const q = this._press(x, y, z, [BOWL.nozzle[0] + ox, BOWL.nozzle[1] + oy],
            TOOL_DROP[held] + (this.faults.dirty?.[held] ?? 0), this.faults.side?.[held]);
          if (Math.abs(q) > Math.abs(p)) p = q;
        }
      }
      const hz = Math.sign(p) * Math.min(MAX_HZ, Math.abs(p) * HZ_PER_MM);
      // a firm touch leaves it a little off for a while
      this.creep = Math.abs(hz) * CREEP > Math.abs(this.creep) ? hz * CREEP : this.creep * Math.exp(-dt / CREEP_S);
      const drift = 40 * Math.sin(t / 97);
      this.level.setFrequency(REST_HZ + hz + (hz ? 0 : this.creep) + drift + this.noise.next() * NOISE_HZ);
    }
    if (held !== this.held) {
      this.held = held;
      const share = (held >= 0 ? TOOL_SHARE : 1) * (this.faults.belts ?? 1);
      SHAKE_HZ.forEach((hz, a) => this.main.setShake?.(a, hz * share, DAMPING));
    }
    this._accel();
  }

  // The head's shaking since the last call, each sample with its time (a
  // main board control period apart)
  _accel() {
    const got = this.main.takeShake?.();
    if (!got || !got.length) return;
    const now = this.main.parkTime() / 1e3, step = 1e6 / CONTROL_HZ; // us
    // the last sample's time: counted on, set again if any were lost
    this.shakeAt = (this.shakeAt ?? now - got.length * step) + got.length * step;
    if (Math.abs(now - this.shakeAt) > 3 * step) this.shakeAt = now;
    if (!this.eboard.lisOn?.()) return;
    const n = () => this.noise.next() * NOISE;
    got.forEach(([ax, ay], i) => {
      const age = now - this.shakeAt + (got.length - 1 - i) * step;
      this.eboard.pushAccel(clamp((-ax + n()) / MM_S2), clamp(G_COUNTS + n() / MM_S2), clamp((ay + n()) / MM_S2), age);
    });
  }
}

const clamp = (v) => Math.max(-32768, Math.min(32764, Math.round(v)));
