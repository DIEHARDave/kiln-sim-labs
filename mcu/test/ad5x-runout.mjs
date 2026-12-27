// SPDX-License-Identifier: GPL-3.0-or-later
// A spool runs out in a print, on Happy Hare: node --experimental-wasm-jspi
// mcu/test/ad5x-runout.mjs hh.zip [several]
// One slot: the print goes on until the toolhead is dry, then feeds the new
// spool; "several": the file changes tools later, so it pauses at the inlet.
//
// Copyright (C) 2026  Hunter Laux

import { startPrinter } from './ad5xprinter.mjs';

const zip = process.argv[2], several = process.argv.includes('several');
const file = ['T0', 'M83', 'G90', 'G1 X100 Y100 Z5 F6000'];
for (let i = 0; i < 260; i++) file.push(`G1 X${i % 2 ? 100 : 130} Y${60 + i % 100} E5 F450`);
if (several) file.push('T1', 'G1 X100 Y100 E5 F450');
const lines = [];
const p = await startPrinter({
  zip, log: (s) => lines.push(s),
  onResponse: (s) => { lines.push(`< ${s}`); if (/^(!!|\/\/ (Slot|IFS|action:prompt_b)|echo)/.test(s)) console.log(p?.now?.().toFixed(0) ?? '-', s.slice(0, 240)); },
  files: { '/home/klipper/printer_data/gcodes/runout.gcode': file.join('\n') + '\n' },
});
const must = async (g) => { const r = await p.gcode(g); if (r.at(-1).startsWith('!!')) console.log('FAILED', g, r.at(-1)); };
await must('G28');
await must('M109 S240');
for (let i = 0; i < 4; i++) await must(`MMU_GATE_MAP GATE=${i} AVAILABLE=1 MATERIAL=PETG TEMP=240`);
await must('T0');
const f = p.world.filament, s = f.strands[0];
s.length = s.tip + 30 + 100; // 100 mm of the print, then the end passes the inlet
const before = [...f.printed];
await must('SDCARD_PRINT_FILE FILENAME=runout.gcode');
let seen, put = false, state, shown = '', resumed = false;
const end = p.now() + 1800;
while (p.now() < end) {
  await p.wait(3);
  state = p.status().print_stats?.state;
  const tail = f.all()[0]?.tail.toFixed(0);
  const line = `${state} inlet ${f.over(0, 'inlet') ? 1 : 0} head ${f.inHead() ? 1 : 0}`;
  if (line !== shown) console.log(p.now().toFixed(0), shown = line, 'old end at', tail, 'out', (f.printed[0] - before[0]).toFixed(0), 'mm', 'gap', f.ends[0] ? (f.ends[0].tail - f.strands[0].tip).toFixed(1) : '-');
  if (!put && state === 'paused') { await p.wait(20); f.insert(0); put = true; console.log(p.now().toFixed(0), 'a new spool goes in'); }
  else if (put && several && !resumed && state === 'paused') { resumed = true; console.log(p.now().toFixed(0), 'RESUME'); await must('RESUME'); }
  if (process.env.LOOK && line === shown) { const v = JSON.stringify(p.look(process.env.LOOK)); if (v !== seen) console.log(p.now().toFixed(0), seen = v); }
  if (state === 'complete' || state === 'error' || state === 'cancelled') break;
}
const want = 260 * 5;
console.log(state, 'printed from slot 1:', (f.printed[0] - before[0]).toFixed(0), 'mm of', want, '| others', f.printed.slice(1).map((v) => v.toFixed(0)).join(' '), '| collisions', p.world.collisions.length, '| slips', JSON.stringify(f.slipped));
if (process.env.V) console.log(lines.filter((l) => new RegExp(process.env.V).test(l)).slice(-(process.env.N ?? 60)).join('\n'));
process.exit(state === 'complete' ? 0 : 1);
