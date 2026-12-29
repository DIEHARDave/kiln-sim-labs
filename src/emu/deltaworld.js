// The FLSun T1 and V400 around their mainboard, which is Klipper's MCU code
// (WasmBoard, src/mcu/wasm/flsun-main: one build for both). The motion is
// on the board's side (mcu/board/sim_delta.c: the drivers, the three
// carriages, the endstops and the probe, to the step); here are the
// printers' numbers, the heaters, the filament sensor and where the nozzle
// is. The lockstep host calls update() before it lets the board run on.
// Pins, geometry and scales: FLSun's stock printer.cfg of each
// (py/config/t1-stage-b.cfg, v400-stage-b.cfg), as qemu/hw/arm/kiln_flsun.c
// has them.
//
// The heaters are fitted to a real T1 and V400; what is assumed is said at
// each number.
//
// This file may be distributed under the terms of the GNU GPLv3 license.

import { effector } from '../sim/delta.ts';
import { FLSUN_T1, FLSUN_V400 } from '../sim/profiles.ts';
import { HeadPath, RecentMotion } from './headpath.js';
import { GENERIC_3950, Node2, thermistor } from './thermal.js';

const EV_GPIO_LEVEL = 1, EV_PWM = 10;
const TAU = Math.PI * 2;
const pin = (name) => ({ port: name.charCodeAt(1) - 65, pin: +name.slice(2) });
const num = (name) => { const p = pin(name); return p.port * 16 + p.pin; };

// Klipper's "EPCOS 100K B57560G104F" (klippy/extras/temperature_sensors.cfg)
const EPCOS = thermistor([[25, 100000], [150, 1641.9], [250, 226.15]]);
// The heaters, each fitted to one heat-up, hold and cool-down of a real T1
// and a real V400 (2026-12-29: nozzles to 200 C, the T1's bed to 45 C, the
// V400's to 55 C; temperature and PWM twice a second, 20 minutes). The fits
// are within 1.5 C (rms) on the nozzles and 0.2 C on the beds. Only the
// ratios are known: the watts are stand-ins, and the rest scales with them.
// Not in here: the part fan and the plastic melting, which cool a nozzle
// that prints.
const T1_HOTEND = { watts: 60, c1: 13.8, c2: 1.39, coupling: 0.184, loss: 0.0485, body: { c: 100, coupling: 0.0447, loss: 0.1 } };
const T1_BED = { watts: 300, c1: 1043, c2: 1.5, coupling: 3, loss: 0.733, body: { c: 425, coupling: 2.93, loss: 1.25 } };
const V400_HOTEND = { watts: 60, c1: 11.9, c2: 2.65, coupling: 0.189, loss: 0.041, body: { c: 37.3, coupling: 0.0413, loss: 0.1 } };
const V400_BED = { watts: 400, c1: 621, c2: 16.4, coupling: 11.3, loss: 2.56, body: { c: 1657, coupling: 21.3, loss: 0.007 } };

export const DELTAS = {
  flsunt1: {
    ...FLSUN_T1.delta,
    // its switch under the bed closes with the nozzle 0.18 mm into it (z_offset)
    probeZ: -0.18,
    driver: 0, // TMC5160s, each on its own SPI pins
    // `up`: the direction pin's level for a positive move (0 for "!" pins)
    axes: [
      { step: 'PE5', dir: 'PD7', enable: 'PE1', up: 0, turn: 60, bus: ['PB4', 'PE0', 'PD5', 'PB3'] }, // cs, sclk, mosi, miso
      { step: 'PB9', dir: 'PC7', enable: 'PD3', up: 0, turn: 60, bus: ['PC6', 'PD0', 'PD1', 'PA8'] },
      { step: 'PB8', dir: 'PE15', enable: 'PD13', up: 0, turn: 60, bus: ['PD9', 'PD10', 'PD11', 'PD8'] },
      { step: 'PD15', dir: 'PB0', enable: 'PB1', up: 0, turn: 4.5, bus: ['PC4', 'PA7', 'PA6', 'PC5'] },
    ],
    endstops: ['PD4', 'PD14', 'PE10'],
    probe: 'PA3',
    runout: { ...pin('PE7'), present: 0 },
    hotend: { heater: 'PA5', sensor: 'PA4', pullup: 510, ohms: GENERIC_3950, node: T1_HOTEND },
    bed: { heater: 'PA2', sensor: 'PA1', pullup: 4700, ohms: GENERIC_3950, node: T1_BED },
  },
  flsunv400: {
    ...FLSUN_V400.delta,
    // its leveling switch hangs 16 mm below the nozzle (z_offset)
    probeZ: 16,
    driver: 1, // TMC2209s, each on its own UART pin
    axes: [
      { step: 'PE3', dir: 'PE2', enable: 'PE4', up: 1, turn: 40, bus: ['PD5'] },
      { step: 'PE0', dir: 'PB9', enable: 'PE1', up: 1, turn: 40, bus: ['PD7'] },
      { step: 'PB5', dir: 'PB4', enable: 'PB8', up: 1, turn: 40, bus: ['PD4'] },
      { step: 'PD6', dir: 'PD3', enable: 'PB3', up: 0, turn: 4.5, bus: ['PD9'] },
    ],
    endstops: ['PA15', 'PA12', 'PC4'],
    probe: 'PA11',
    runout: { ...pin('PA4'), present: 1 },
    hotend: { heater: 'PC3', sensor: 'PC1', pullup: 4700, ohms: EPCOS, node: V400_HOTEND },
    bed: { heater: 'PA0', sensor: 'PC0', pullup: 4700, ohms: EPCOS, node: V400_BED },
  },
};

const START_BELOW_TOP = 50; // the carriages at power on, mm down (assumed)
const CHIP_C = 35; // the chip's own temperature (assumed)
// Past these the frame or the bed stops the head (assumed): a crash. The
// bed gives (the T1's switch is under it: it closes at -0.18, and the probe
// overshoots a little)
const BED_GIVES = 1, OVER_TOP = 3;

/** What sim_delta.c takes (its struct spec): all numbers, in its order */
export function spec(d) {
  const top = d.endstopZ + Math.sqrt(d.arm ** 2 - d.radius ** 2);
  return [
    d.radius, d.arm, ...d.angles, top, top - START_BELOW_TOP, d.probeZ,
    ...d.axes.flatMap((a) => [num(a.step), num(a.dir), num(a.enable), a.up, a.turn, ...[0, 1, 2, 3].map((i) => (a.bus[i] ? num(a.bus[i]) : 0))]),
    ...d.endstops.map(num), num(d.probe), d.driver,
  ];
}

export class DeltaWorld {
  /**
   * @param {object} o
   * @param {import('./wasmboard.js').WasmBoard} o.board  the mainboard
   * @param {'flsunt1' | 'flsunv400'} o.printer
   * @param {boolean} [o.path]  keep the nozzle's path for takePath()
   */
  constructor({ board, printer, path = false }) {
    const d = (this.d = DELTAS[printer]);
    this.board = board;
    this.stepwise = true; // one board, but the path is wanted every lockstep step (klippyhost.js)
    this.top = d.endstopZ + Math.sqrt(d.arm ** 2 - d.radius ** 2);
    this.log = [];
    this.collisions = [];
    this.crashed = false;
    this.filament = true; // at its sensor
    this.out = 0; // mm of plastic out of the nozzle
    this.pushed = 0; // the furthest the extruder has pushed (what a retraction pulls back comes out no second time)
    this.path = path ? new HeadPath(0.05) : null;
    this.recent = path ? new RecentMotion() : null;
    board.setDelta(spec(d));
    this.heaters = [d.hotend, d.bed].map((h) => ({
      ...h, node: new Node2(h.node), out: num(h.heater), sensor: pin(h.sensor), duty: 0,
    }));
    this.t = 0;
    // the chip's temperature sensor (STM32F103: 1.43 V at 25 C, 4.3 mV/C falling)
    board.setAnalog(15, 14, ((1.43 - 0.0043 * (CHIP_C - 25)) / 3.3) * 65535);
    this.update();
  }

  /** The nozzle, mm */
  position() {
    return effector(this.d, this.board.deltaAxes()) ?? this.last ?? [0, 0, this.d.endstopZ];
  }

  /** The motors' angles (rad): the towers A B C, the extruder */
  angles() {
    return this.board.deltaAxes().map((mm, i) => (mm / this.d.axes[i].turn) * TAU);
  }

  temps() {
    return { hotend: this.heaters[0].node.temp, bed: this.heaters[1].node.temp };
  }

  /**
   * By hand: filament at its sensor, or none
   * @param {{ filament?: unknown }} change
   */
  set({ filament }) {
    if (filament !== undefined) this.filament = !!filament;
  }

  _heat(to) {
    const dt = to - this.t;
    if (dt <= 0) return;
    for (const h of this.heaters) h.node.advance(dt, h.duty);
    this.t = to;
  }

  /** Bring the board's inputs up to where everything is */
  update() {
    const { board, d } = this;
    for (const [t, type, port, p, value] of board.readEvents()) {
      const h = this.heaters.find((o) => o.out === port * 16 + p);
      if (!h) continue;
      this._heat(t);
      if (type === EV_GPIO_LEVEL) h.duty = value;
      else if (type === EV_PWM) h.duty = value / board.pwmMax;
    }
    const now = board.parkTime() / 1e9;
    this._heat(now);
    for (const h of this.heaters) {
      const r = h.ohms(h.node.temp);
      board.setAnalog(h.sensor.port, h.sensor.pin, (r / (r + h.pullup)) * 65535);
    }
    board.setInput(d.runout.port, d.runout.pin, this.filament ? d.runout.present : 1 - d.runout.present);
    const axes = board.deltaAxes(), at = this.position();
    this.last = at;
    if (axes[3] > this.pushed) {
      this.out += axes[3] - this.pushed;
      this.pushed = axes[3];
    }
    this._crash(at, axes);
    this.path?.add(now, at[0], at[1], at[2], this.out);
    this.recent?.add(now, at[0], at[1]);
  }

  _crash([, , z], axes) {
    const high = Math.max(...axes.slice(0, 3)) - this.top;
    const bad = z < -BED_GIVES ? `the nozzle ${(-z).toFixed(1)} mm into the bed`
      : high > OVER_TOP ? `a carriage ${high.toFixed(1)} mm past its endstop` : null;
    if (bad && !this.crashed) {
      this.collisions.push(`CRASH: ${bad}`);
      this.log.push(`CRASH: ${bad}`);
    }
    this.crashed = !!bad;
  }

  recentMotion(seconds) { return this.recent ? this.recent.last(seconds) : []; }

  takePath() { return this.path ? this.path.take() : []; }
}
