// SPDX-License-Identifier: GPL-3.0-or-later
// The AD5X's cutter lever and bed scale as measured, for both of its
// worlds: ad5xworld.js (the boards emulated) and ad5xklipper.js (Klipper's
// code in WebAssembly).
//
// The cutter: a lever at the left of the frame, in front (Kiln OS ifs.cfg
// cut_gcode: the head goes to y cut_y_offset - 7.5, then left to x
// cut_x_offset - 2.5, unit.cfg's offsets 0). The head touches it at x 12
// and has it fully in at x -1.3, where the blade has gone through the
// strand. Its Hall sensor (eboard:PA2) reads mid-scale at rest and rises
// to full scale, slowly at first, then faster and faster: 0.50 at rest,
// 0.55 at x 4, 1.0 pressed. All as measured on one printer
// (kilnos-labs/kiln-os#120).

const LEVER_FROM = 12, LEVER_BOTTOM = -1.3, LEVER_Y = 0;
const HALL_REST = 32768, HALL_IN = 65535;
const HALL_CURVE = 4.5; // a tenth of the rise by x 4

/** How far the head at (x, y) has the cutter's lever in, 0 to 1 */
export function leverDepth(x, y) {
  if (y > LEVER_Y || x >= LEVER_FROM) return 0;
  return Math.min(1, (LEVER_FROM - x) / (LEVER_FROM - LEVER_BOTTOM));
}

/** The lever's Hall sensor (eboard:PA2), 16-bit full scale */
export function knifeHall(depth) {
  return Math.round(HALL_REST + (HALL_IN - HALL_REST) * depth ** HALL_CURVE);
}

// The bed weighing board (Kiln OS ad5x_weight.py, docs/ad5x/bed-weighing-
// board.md): its raw count is 56 a gram over 8709000, its grams go in
// steps of 20
const RAW_ZERO = 8709000, RAW_PER_GRAM = 56, GRAM_STEP = 20;

/** Its answer to one command, without the line's end; null: nothing */
export class BedScale {
  /** @param {() => number} load  grams on the bed */
  constructor(load) {
    this.load = load;
    this.tare = 0;
  }

  answer(cmd) {
    if (cmd === 'H1') {
      this.tare = this.load();
      return 'command H1 ok. tare done';
    }
    if (cmd === 'H7') {
      const g = this.load() - this.tare;
      return `command H7 ok. ${Math.round(RAW_ZERO + g * RAW_PER_GRAM)} ${Math.round(g / GRAM_STEP) * GRAM_STEP} g`;
    }
    return cmd ? `command ${cmd} ok.` : null;
  }
}
