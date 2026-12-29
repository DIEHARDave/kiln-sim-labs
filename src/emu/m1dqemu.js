// SPDX-License-Identifier: GPL-3.0-or-later
// The Sovol M1D's seven boards on QEMU (qemu/hw/arm/kiln_m1d.c, KilnBoard)
// in place of Klipper's MCU code in WebAssembly: they run firmware files as
// they would be flashed. The bus and the printer are the ones the
// WebAssembly boards have (canbus.js, m1dworld.js); what differs is here:
//
//  - the boards' frames name their wire in the pad byte: the CAN bus, or
//    the bridge board's USB cable to can0. Klippy is on that cable only
//  - the boards have their drivers, heaters, thermistors, fans and
//    accelerometers themselves, and report where their motors are
//
// This file may be distributed under the terms of the GNU GPLv3 license.

import { CanBus } from './canbus.js';
import { KilnBoard, LOCKSTEP } from './kilnboard.js';
import { M1dWorld } from './m1dworld.js';

const WIRE = 5, WIRE_CAN = 0, WIRE_USB = 1;
const EV_RESET = 4, EV_POSITION = 20, EV_HEAT = 22, IV_EDDY = 1, IV_FAULT = 3;
const FAULTS = { dead: 1, stuck: 2, open: 4, loose: 8 };

// Each board's machine is kiln-m1d-<name>. `shift`: 2^shift ns an
// instruction, about what a 168 MHz M4 and a 72 MHz M3 take. `motors`: as
// the machine numbers them (its MotorDefs), by m1dworld.js's names
export const M1D_QEMU = {
  mcu: { shift: 3 },
  main: { shift: 3, motors: ['x', 'x1', 'y', 'y1', 'z', 'z1', 'z2', 'z3'] },
  t0: { shift: 4, motors: ['e0', 'lift'] },
  flex: { shift: 4, motors: ['e1'] },
  nozzle: { shift: 4 },
  feed: { shift: 4, motors: ['selector', 'feed'] },
  chamber: { shift: 4 },
};

const bits = new DataView(new ArrayBuffer(4));
const toFloat = (u) => { bits.setUint32(0, u); return bits.getFloat32(0); };
const fromFloat = (f) => { bits.setFloat32(0, f); return bits.getUint32(0); };

/** A board with what m1dworld.js asks of a WasmBoard */
export class M1dBoard {
  /**
   * @param {object} o  as KilnBoard.boot's
   * @param {keyof typeof M1D_QEMU} o.name
   */
  static async boot({ name, factory, instantiate, firmware, log }) {
    return new M1dBoard(name, await KilnBoard.boot({
      factory, instantiate, firmware, log, flags: LOCKSTEP, machine: `kiln-m1d-${name}`, shift: M1D_QEMU[name].shift,
    }));
  }

  constructor(name, board) {
    this.name = name;
    this.board = board;
    this.resets = 0;
    /** what each heater has really reached, C (as its machine numbers them) */
    this.heat = [];
    this.moved = (_motor, _mm) => {};
  }
  parkTime() { return this.board.parkTime(); }
  parked(seq) { return this.board.parked(seq); }
  resume(ns) { this.board.resume(ns); }
  setFlag(flag, on) { this.board.setFlag(flag, on); }
  readTx() { return this.board.readTx(); }
  txPending() { return this.board.txPending(); }
  writeRx(bytes) { return this.board.writeRx(bytes); }
  setInput(port, pin, on) { return this.board.setInput(port, pin, on); }
  setCoil(hz) { return this.board.setValue(IV_EDDY, 0, fromFloat(hz)); }
  power(on) { return this.board.power(on); }
  /**
   * What is wrong with a heater: 'dead' (no current), 'stuck' (always on);
   * with its thermistor: 'open' (its wire is broken), 'loose' (it reads the
   * air). No names: mended
   */
  heaterFault(index, ...names) { return this.board.setValue(IV_FAULT, index, names.reduce((v, n) => v | FAULTS[n], 0)); }
  // (the board's own)
  setAnalog() {}
  setTacho() {}
  addAccelerometer() {}

  /** Nothing for the world to work out: the motors' places go to moved() */
  readEvents() {
    for (const [, type, , index, value] of this.board.readEvents()) {
      if (type === EV_POSITION) this.moved(M1D_QEMU[this.name].motors[index], toFloat(value));
      else if (type === EV_HEAT) this.heat[index] = toFloat(value);
      else if (type === EV_RESET) this.resets++;
    }
    return [];
  }
}

/** The boards' CAN bus and the bridge's USB cable */
export class M1dBus extends CanBus {
  /** One frame, from a board or (null) from klippy; true: klippy gets it */
  send(frame, from) {
    if (!from) {
      const f = frame.slice();
      f[WIRE] = WIRE_USB;
      this._put(this.boards.find((b) => b.name === 'mcu'), f);
      this.frames++;
      return false;
    }
    if (frame[WIRE] === WIRE_CAN) {
      this.frames++;
      for (const b of this.boards) if (b !== from && !this.off.has(b.name)) this._put(b, frame);
      return false;
    }
    const f = frame.slice();
    f[WIRE] = 0;
    return this.toKlippy(f);
  }
}

export class M1dQemuWorld extends M1dWorld {
  constructor(o) {
    super(o);
    for (const b of Object.values(o.boards)) {
      b.moved = (motor, mm) => {
        if (motor in this.moved) this.moved[motor] += mm - this.pos[motor];
        this.pos[motor] = mm;
        this.anyMoved = true;
      };
    }
  }

  // The heaters, thermistors and fans are the boards' own
  _slow() {}

  // A cable pulled takes the board's supply and its wires
  _plugs() {
    for (const [name, on] of Object.entries(this.plugged)) {
      if (on === !this.can.off.has(name)) continue;
      if (on) this.can.off.delete(name);
      else this.can.off.add(name);
      this.b[name].power(on);
    }
  }
}

