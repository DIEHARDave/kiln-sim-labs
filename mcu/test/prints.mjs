// SPDX-License-Identifier: GPL-3.0-or-later
// Whole prints, one after another, watched for the printer's clock standing
// still: a small square with PRINT_START and PRINT_END, on the Creator 5 or
// (ad5x) the AD5X. usage: node --experimental-wasm-jspi mcu/test/prints.mjs [ad5x]
//
// Copyright (C) 2026  Hunter Laux

const ad5x = process.argv.includes('ad5x');
const { startPrinter } = await import(ad5x ? './ad5xprinter.mjs' : './c5printer.mjs');
const FOLDER = '/home/klipper/printer_data/gcodes', PRINTS = 3, STUCK_S = 20;

function square(cx, cy) {
  const g = ['PRINT_START BED_TEMP=60 EXTRUDER_TEMP=210 TOOL=0', 'G90', 'M83', 'G92 E0'];
  for (let layer = 1; layer <= 15; layer++) {
    g.push(`G1 Z${(layer * 0.2).toFixed(2)} F600`);
    for (let r = 5; r > 0.5; r -= 0.5) {
      g.push(`G1 X${cx - r} Y${cy - r} F9000`);
      for (const [sx, sy] of [[1, -1], [1, 1], [-1, 1], [-1, -1]]) g.push(`G1 X${cx + sx * r} Y${cy + sy * r} E${(2 * r * 0.0333).toFixed(4)} F3000`);
    }
  }
  return [...g, 'PRINT_END'].join('\n') + '\n';
}

const said = [];
const p = await startPrinter({ onResponse: (s) => said.push(s), log: (s) => { if (/lockstep:/.test(s)) console.log(s); } });
p.py.FS.mkdirTree(FOLDER);
p.py.FS.writeFile(`${FOLDER}/square.gcode`, square(110, 110));
let bad = 0;
for (let n = 1; n <= PRINTS && !bad; n++) {
  const from = said.length, t0 = p.now();
  p.host.gcode('SDCARD_PRINT_FILE FILENAME=square.gcode');
  let last = p.now(), moved = Date.now(), end = null;
  while (!end) {
    await new Promise((r) => setTimeout(r, 250));
    if (p.now() > last) { last = p.now(); moved = Date.now(); }
    end = said.slice(from).find((s) => /Done printing file|^!!|Shutdown/.test(s))
      ?? (Date.now() - moved > STUCK_S * 1000 ? `the clock stands still at ${last.toFixed(6)} s` : p.now() - t0 > 3600 ? 'no end in an hour' : null);
  }
  const ok = /Done printing/.test(end);
  console.log(`${ok ? 'ok  ' : 'FAIL'} print ${n}: ${end} (${(p.now() - t0).toFixed(0)} s)`);
  if (!ok) bad++;
}
console.log(bad ? 'failed' : 'all passed');
process.exit(bad ? 1 : 0);
