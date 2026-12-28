// The nozzle size a printer on Kiln OS's config starts with: nozzle.cfg in
// its config folder, as Kiln's own SET_NOZZLE_SIZE writes it (included after
// the printer's [extruder], before unit.cfg and local.cfg). No nozzle.cfg:
// the config's size, 0.4 mm on the AD5X.
//
// This file may be distributed under the terms of the GNU GPLv3 license.

export const NOZZLE_FILE = '/home/klipper/printer_data/config/nozzle.cfg';
/** The sizes SET_NOZZLE_SIZE takes, mm */
export const NOZZLE_SIZES = [0.2, 0.25, 0.4, 0.6, 0.8, 1];

/**
 * What was asked for (?nozzle=) as one of them, else null: the config's own
 * @param {unknown} v
 * @returns {number | null}
 */
export function nozzleSize(v) {
  const n = v === null || v === '' ? NaN : Number(v);
  return NOZZLE_SIZES.includes(n) ? n : null;
}

/**
 * nozzle.cfg for a size
 * @param {number} size
 * @returns {string}
 */
export function nozzleConfig(size) {
  if (!NOZZLE_SIZES.includes(size)) throw new Error(`nozzle: one of ${NOZZLE_SIZES.join(', ')} mm, not ${size}`);
  return `[extruder]\nnozzle_diameter: ${size}\n`;
}
