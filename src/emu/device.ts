// What tells one simulated printer from another where a program asks:
// Moonraker's machine and kiln_os answers (moonshim.ts), the spools
// (spoolman.ts), the host HelixScreen reads (src/helix/)
//
// Copyright (C) 2026  Hunter Laux
// This file may be distributed under the terms of the GNU GPLv3 license.

export type KlipperPrinter = 'creator5pro' | 'ad5x';

export interface SimDevice {
  /** Kiln's device id and codename (device.toml) */
  id: string;
  codename: string;
  name: string;
  model: string;
  /** /proc/device-tree/compatible, NUL-separated */
  compatible: string;
  /** Where the four spools hang, as Spoolman's locations */
  spools: string[];
  /** The middle of the bed, mm */
  center: [number, number];
}

export const DEVICES: Record<KlipperPrinter, SimDevice> = {
  creator5pro: {
    id: 'creator5', codename: 'Creator5', name: 'Flashforge Creator 5 Pro', model: 'Creator 5 Pro',
    compatible: 'flashforge,creator5\0ingenic,x2600\0',
    spools: ['Creator 5 T0', 'Creator 5 T1', 'Creator 5 T2', 'Creator 5 T3'],
    center: [130, 130],
  },
  ad5x: {
    id: 'ad5x', codename: 'AD5X', name: 'Flashforge AD5X', model: 'AD5X',
    compatible: 'flashforge,ad5x\0ingenic,x2600\0',
    spools: ['AD5X slot 1', 'AD5X slot 2', 'AD5X slot 3', 'AD5X slot 4'],
    center: [110, 110],
  },
};
