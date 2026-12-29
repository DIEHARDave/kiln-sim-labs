// SPDX-License-Identifier: GPL-3.0-or-later
// The Creator 5's heaters and their thermistors, for boards that don't
// model them themselves (WasmBoard: Klipper's MCU code alone): the four
// hotends on the heater board, the bed on the main board. Each heater
// output's level changes come with their clock (the board's events), so
// a soft-PWM duty is integrated exactly; each thermistor's ADC input is
// set from its node's temperature (Generic 3950 on a 4.7 kOhm pull-up).
//
// Copyright (C) 2026  Hunter Laux

import { EV_GPIO_LEVEL } from './wasmboard.js';

const AMBIENT_C = 25;
const BOARD_C = 39; // the real one idle (Kiln's docs/creator5/klipper.md)
const STEP_S = 0.05; // integration step (the fastest time constant is seconds)

// A Steinhart-Hart curve through three points, the coefficients worked out
// as klippy's thermistor.py does (not a plain beta 3950: that reads about
// 14 C low at 200 C)
function steinhartHart(pts) {
  const [[it1, l1], [it2, l2], [it3, l3]] = pts.map(([t, r]) => [1 / (t + 273.15), Math.log(r)]);
  const ln3 = (x) => x * x * x;
  const it12 = it1 - it2, it13 = it1 - it3, l12 = l1 - l2, l13 = l1 - l3;
  const l3_12 = ln3(l1) - ln3(l2), l3_13 = ln3(l1) - ln3(l3);
  const c3 = (it12 - (it13 * l12) / l13) / (l3_12 - (l3_13 * l12) / l13);
  const c2 = (it12 - c3 * l3_12) / l12;
  const c1 = it1 - c2 * l1 - c3 * ln3(l1);
  return { c1, c2, c3 };
}

/** A thermistor's resistance (Ohm) at a temperature (C), from three points of it ([C, Ohm], as Klipper's sensor list has them): the curve solved for ln R */
export function thermistor(pts) {
  const { c1, c2, c3 } = steinhartHart(pts);
  return (tempC) => {
    const y = 1 / (tempC + 273.15);
    let x = Math.log(100000) + 3950 * (y - 1 / 298.15); // beta's guess
    for (let i = 0; i < 20; i++) {
      const f = c1 + c2 * x + c3 * x * x * x - y;
      x -= f / (c2 + 3 * c3 * x * x);
    }
    return Math.exp(x);
  };
}

/** Klipper's "Generic 3950" (klippy/extras/temperature_sensors.cfg) */
export const GENERIC_3950 = thermistor([[25, 100000], [150, 1770], [250, 230]]);

/** The printers' usual one's resistance (Ohm) at tempC */
export const ntcOhms = GENERIC_3950;

// The level the ADC sees, 0-65535 of the supply, on a 4.7 kOhm pull-up
export function ntcLevel(tempC) {
  const r = ntcOhms(tempC);
  return Math.round((r / (r + 4700)) * 65535);
}

/**
 * Two nodes: the heater in a block (c1) that loses heat to the air
 * (loss) and warms the thermistor (c2) through `coupling`. With `body`, a
 * third: what the block also has to warm (a bed's plate, a hotend's heat
 * sink), which loses heat of its own.
 */
export class Node2 {
  /** @param {{ watts: number, c1: number, c2: number, coupling: number, loss: number, body?: { c: number, coupling: number, loss: number } }} o */
  constructor({ watts, c1, c2, coupling, loss, body }) {
    Object.assign(this, { watts, c1, c2, coupling, loss, body });
    this.block = AMBIENT_C;
    this.temp = AMBIENT_C;
    this.bodyTemp = AMBIENT_C;
  }
  /** `on`: whether it heats, or how much of its power (0 to 1) */
  advance(dt, on) {
    const p = this.watts * Number(on);
    const n = Math.max(1, Math.ceil(dt / STEP_S));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      const flow = this.coupling * (this.block - this.temp);
      let soak = 0;
      if (this.body) {
        soak = this.body.coupling * (this.block - this.bodyTemp);
        this.bodyTemp += (h * (soak - this.body.loss * (this.bodyTemp - AMBIENT_C))) / this.body.c;
      }
      this.block += (h * (p - flow - soak - this.loss * (this.block - AMBIENT_C))) / this.c1;
      this.temp += (h * flow) / this.c2;
    }
  }
}

// The hotend: QEMU's heater board model's (qemu/hw/arm/kiln_n32g455.c),
// fitted to Kiln OS's PID values for the real hotend (pid_Kp 24.142,
// Ki 4.299, Kd 33.895): a 10.6 s relay period; Kiln's PID reaches 199 C
// from 25 C in about 27 s, 4.5 C over, within 1 C from about 40 s
export const HOTEND = { watts: 76.8, c1: 5.33, c2: 2.43, coupling: 0.526, loss: 0.189 };
// The bed, fit to the Creator 5 Pro's own klippy logs (heater_bed's
// temperature and PWM each second, two heat-ups to 85 C, 2026-12-16/18):
// 23.6 to 84 C in 142 s at full power, about 0.5 C/s at first; the fit
// is within about 1 C (rms) of both. Only the ratios are known: 400 W is
// a stand-in for the heater's power, c1 and loss scale with it. The
// thermistor follows the plate within about 0.5 s
const BED = { watts: 400, c1: 860, c2: 1.5, coupling: 3.0, loss: 1.15 };

const pin = (name) => ({ port: name.charCodeAt(1) - 65, pin: +name.slice(2) });

export class C5Thermal {
  /**
   * @param {object} o
   * @param {import('./wasmboard.js').WasmBoard} o.heater  heaters PC6-PC9 (on while PA3 is), thermistors PC0 PA4 PA5 PA7
   * @param {import('./wasmboard.js').WasmBoard} o.main  the bed: heater PD2, thermistor PC3; the chamber's PC1
   */
  constructor({ heater, main }) {
    this.heater = heater;
    this.main = main;
    // Kiln OS creator5.cfg's pins
    this.hotends = ['PC6', 'PC7', 'PC8', 'PC9'].map((h, i) => ({
      node: new Node2(HOTEND), heater: pin(h), sensor: pin(['PC0', 'PA4', 'PA5', 'PA7'][i]), level: 0,
    }));
    this.power = { ...pin('PA3'), level: 0 }; // [output_pin hotend_power]
    this.bed = { node: new Node2(BED), heater: pin('PD2'), sensor: pin('PC3'), level: 0 };
    this.chamber = pin('PC1');
    /** The main board chip's temperature (C), its ADC_TEMPERATURE */
    this.boardC = BOARD_C;
    this.t = { heater: 0, main: 0 };
    /** Faults to test with, each a list of hotends (0-3) or 'bed' (world.js) */
    this.faults = {};
    this.events = { heater: [], main: [] }; // the boards' other events, for whoever wants them
    this._sensors();
  }

  /** The temperatures (C): the four hotends, the bed */
  temps() {
    return { hotends: this.hotends.map((h) => h.node.temp), bed: this.bed.node.temp };
  }

  // What the ADC sees of a heater's thermistor: open (a broken wire: the
  // pull-up alone), or loose (out of its block: it reads the air)
  _level(id, node) {
    if (this.faults.sensorOpen?.includes(id) || this.faults.nozzleOut?.includes(id)) return 65535;
    return ntcLevel(this.faults.sensorLoose?.includes(id) ? AMBIENT_C : node.temp);
  }

  // Does the heater get power: its pin, but for a dead one or a stuck switch
  _on(id, level) {
    if (this.faults.heaterDead?.includes(id) || this.faults.nozzleOut?.includes(id)) return false;
    return level === 1 || !!this.faults.heaterStuck?.includes(id);
  }

  _sensors() {
    this.hotends.forEach((h, i) => this.heater.setAnalog(h.sensor.port, h.sensor.pin, this._level(i, h.node)));
    this.main.setAnalog(this.bed.sensor.port, this.bed.sensor.pin, this._level('bed', this.bed.node));
    this.main.setAnalog(this.chamber.port, this.chamber.pin, ntcLevel(AMBIENT_C));
    // counts between the board's factory words (mcu/board/gpio.c)
    this.main.setAnalog(15, 14, ((993 + ((this.boardC - 25) * (993 - 799)) / 65) / 4095) * 65535);
  }

  _run(which, to) {
    const dt = to - this.t[which];
    if (dt <= 0) return;
    if (which === 'heater') {
      const powered = this.power.level === 1;
      this.hotends.forEach((h, i) => h.node.advance(dt, powered && this._on(i, h.level)));
    } else {
      this.bed.node.advance(dt, this._on('bed', this.bed.level));
    }
    this.t[which] = to;
  }

  _board(which, board, now) {
    for (const e of board.readEvents()) {
      const [t, type, port, p, value] = e;
      this._run(which, t);
      if (type === EV_GPIO_LEVEL) {
        if (which === 'heater') {
          if (port === this.power.port && p === this.power.pin) this.power.level = value;
          for (const h of this.hotends) if (port === h.heater.port && p === h.heater.pin) h.level = value;
        } else if (port === this.bed.heater.port && p === this.bed.heater.pin) {
          this.bed.level = value;
        }
      }
      const q = this.events[which];
      q.push(e);
      if (q.length > 20000) q.splice(0, q.length - 20000);
    }
    this._run(which, now);
  }

  /** Run the heaters to the boards' time (s) and set the thermistors */
  update() {
    this._board('heater', this.heater, this.heater.parkTime() / 1e9);
    this._board('main', this.main, this.main.parkTime() / 1e9);
    this._sensors();
  }
}
