// SPDX-License-Identifier: GPL-3.0-or-later
// The AD5X with a 0.6 mm nozzle saved (startPrinter's nozzle), a part of
// npm run test:ad5x. A process of its own: Pyodide starts once in one.

import assert from 'node:assert/strict';
import { startPrinter } from './ad5xprinter.mjs';

const p = await startPrinter({ nozzle: 0.6 });
const size = p.look("[printer.lookup_object('toolhead').get_extruder().nozzle_diameter, printer.lookup_object('ad5x_nozzle').get_status(0)['saved']]");
assert.deepEqual(size, [0.6, 0.6], 'the nozzle klippy runs with, and the saved one');
console.log('ok  a 0.6 mm nozzle');
process.exit(0);
