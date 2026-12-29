// SPDX-License-Identifier: GPL-3.0-or-later
// The FLSun T1 or V400 in Node: Klipper's own MCU code for their mainboard
// (src/mcu/wasm/flsun-main, mcu/build.sh) under Kiln OS's klippy
// (src/kiln/klippy-flsun.zip, py/stage_flsun.sh) and this repository's
// config of each, in lockstep, with the printer around them
// (src/emu/deltaworld.js). As ad5xprinter.mjs; needs
// --experimental-wasm-jspi.

import fs from 'node:fs';
import path from 'node:path';
import { loadPyodide } from 'pyodide';
import { WasmBoard } from '../../src/emu/wasmboard.js';
import { setupKlippyHost } from '../../src/emu/klippyhost.js';
import { DeltaWorld } from '../../src/emu/deltaworld.js';

const SIM = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const W = path.join(SIM, 'src/mcu/wasm');
const CONFIG = { flsunt1: 't1-stage-b.cfg', flsunv400: 'v400-stage-b.cfg' };
const DATA = '/home/klipper/printer_data';

/**
 * Boot the printer; resolves once klippy is Ready.
 * @param {'flsunt1' | 'flsunv400'} printer
 * @param {object} [o]
 * @param {(s: string) => void} [o.log]
 * @param {(s: string) => void} [o.onResponse]
 * @param {Record<string, string>} [o.files]  G-code files (name: text)
 */
export async function startPrinter(printer, { log = () => {}, onResponse = () => {}, files = {} } = {}) {
  const board = await WasmBoard.create({
    name: 'mcu',
    factory: (await import(path.join(W, 'flsun-main.mjs'))).default,
    dict: JSON.parse(fs.readFileSync(path.join(W, 'flsun-main.dict'))),
    module: await WebAssembly.compile(fs.readFileSync(path.join(W, 'flsun-main.wasm'))),
    log: (s) => log(`[mcu] ${s}`),
  });
  const py = await loadPyodide({ stdout: (s) => !s.startsWith('Stats') && log(`[klippy] ${s}`), stderr: (s) => log(`[klippy!] ${s}`) });
  await py.loadPackage(['cffi', 'jinja2']);
  py.unpackArchive(new Uint8Array(fs.readFileSync(path.join(SIM, 'src/kiln/klippy-flsun.zip'))), 'zip', { extractDir: '/' });
  for (const d of ['config', 'gcodes']) py.FS.mkdirTree(`${DATA}/${d}`);
  const cfg = fs.readFileSync(path.join(SIM, 'py/config', CONFIG[printer]), 'utf8');
  py.FS.writeFile(`${DATA}/config/printer.cfg`, cfg.replace('path: /gcodes', `path: ${DATA}/gcodes`));
  py.FS.writeFile(`${DATA}/config/kiln-sim-print.cfg`, fs.readFileSync(path.join(SIM, 'py/config/flsun-print.cfg'), 'utf8'));
  for (const [n, text] of Object.entries(files)) py.FS.writeFile(`${DATA}/gcodes/${n}`, text);
  const world = new DeltaWorld({ board, printer, path: true });

  let ready, failed, pending = null, status = {};
  const isReady = new Promise((r, f) => { ready = r; failed = f; });
  const host = await setupKlippyHost({
    py, files: {}, world, board,
    onStatus: (s) => { status = s; },
    onResponse: (s) => {
      onResponse(s);
      if (s.includes('Klipper state: Ready')) ready();
      if (s.includes('Klipper state: Shutdown')) failed(new Error('klippy shut down'));
      if (!pending) return;
      pending.lines.push(s);
      if (s === 'ok' || s.startsWith('ok ') || s.startsWith('!!')) { const p = pending; pending = null; p.done(p.lines); }
    },
  });
  const now = () => board.parkTime() / 1e9;
  const until = (t) => new Promise((r) => { const i = setInterval(() => { if (now() >= t) { clearInterval(i); r(); } }, 5); });
  const p = {
    host, world, board, py, now,
    /** klippy's objects, four times a second (kiln_lockstep.py's STATUS_OBJECTS) */
    status: () => status,
    /** A Python expression on klippy's Printer, `printer` */
    look: (expr) => JSON.parse(py.runPython(`import json, sys
printer = sys.modules['klippy'].kiln_printer
json.dumps(${expr}, default=str)`)),
    wait: (s) => until(now() + s),
    /** One line; resolves with its responses, the last "ok" or "!! ..." */
    gcode: (line) => new Promise((done) => { pending = { lines: [], done }; host.gcode(line); }),
    /** Klippy started again (FIRMWARE_RESTART), once Ready */
    async restarted() {
      const again = new Promise((r, f) => { ready = r; failed = f; });
      host.gcode('FIRMWARE_RESTART');
      await again;
      await p.wait(1);
    },
    exited: host.run(`${DATA}/config/printer.cfg`),
  };
  await isReady;
  await p.wait(1);
  return p;
}
