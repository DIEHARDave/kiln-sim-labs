// SPDX-License-Identifier: GPL-3.0-or-later
// The Flashforge AD5X in Node: Klipper's own MCU code for its three boards
// (src/mcu/wasm/ad5x-*, mcu/build.sh) under Kiln OS's klippy and AD5X
// config (src/kiln/klippy-ad5x.zip, py/stage_ad5x.sh), in lockstep, with
// the printer around them (src/emu/ad5xklipper.js). As c5printer.mjs; needs
// --experimental-wasm-jspi.
//
// Copyright (C) 2026  Hunter Laux

import fs from 'node:fs';
import path from 'node:path';
import { loadPyodide } from 'pyodide';
import { WasmBoard } from '../../src/emu/wasmboard.js';
import { setupKlippyHost } from '../../src/emu/klippyhost.js';
import { NOZZLE_FILE, nozzleConfig } from '../../src/emu/nozzle.js';
import { AD5XWorld } from '../../src/emu/ad5xklipper.js';

const SIM = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const W = path.join(SIM, 'src/mcu/wasm');

/**
 * Boot the printer; resolves once klippy is Ready.
 * @param {object} [o]
 * @param {string} [o.zip]  the staged tree (default: Kiln's own IFS driver)
 * @param {(s: string) => void} [o.log]
 * @param {(s: string) => void} [o.onResponse]
 * @param {Record<string, string>} [o.files]  files to put in place before the start (path: text)
 * @param {number} [o.nozzle]  the nozzle size saved on the printer, mm (default: none, the config's 0.4)
 * @param {object} [o.world]  options for AD5XWorld
 */
export async function startPrinter({ zip = path.join(SIM, 'src/kiln/klippy-ad5x.zip'), log = () => {},
                                     onResponse = () => {}, files = {}, nozzle, world: opts = {} } = {}) {
  const board = async (name) => WasmBoard.create({
    name,
    factory: (await import(path.join(W, `${name}.mjs`))).default,
    dict: JSON.parse(fs.readFileSync(path.join(W, `${name}.dict`))),
    module: await WebAssembly.compile(fs.readFileSync(path.join(W, `${name}.wasm`))),
    log: (s) => log(`[${name}] ${s}`),
  });
  const main = await board('ad5x-main'), eboard = await board('ad5x-eboard'), ifs = await board('ad5x-ifs');
  const py = await loadPyodide({ stdout: (s) => !s.startsWith('Stats') && log(`[klippy] ${s}`), stderr: (s) => log(`[klippy!] ${s}`) });
  await py.loadPackage(['cffi', 'jinja2']);
  py.unpackArchive(new Uint8Array(fs.readFileSync(zip)), 'zip', { extractDir: '/' });
  if (nozzle) py.FS.writeFile(NOZZLE_FILE, nozzleConfig(nozzle));
  for (const [p, text] of Object.entries(files)) py.FS.writeFile(p, text);
  const world = new AD5XWorld({ main, eboard, ifs, ...opts });

  let ready, failed, pending = null, status = {};
  const isReady = new Promise((r, f) => { ready = r; failed = f; });
  const host = await setupKlippyHost({
    py, files: {}, world,
    boards: [{ board: main, path: '/dev/ttyS2' }, { board: eboard, path: '/dev/ttyS5' }, { board: ifs, path: '/dev/ttyS4' }],
    devices: [{ path: '/dev/ttyS7', answer: (l) => world.weigh(l) }],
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
  const now = () => main.parkTime() / 1e9;
  const until = (t) => new Promise((r) => { const i = setInterval(() => { if (now() >= t) { clearInterval(i); r(); } }, 5); });
  const printer = {
    host, world, boards: { main, eboard, ifs }, py, now,
    /** klippy's objects, four times a second (kiln_lockstep.py's STATUS_OBJECTS) */
    status: () => status,
    /** A Python expression on klippy's Printer, `printer` */
    look: (expr) => JSON.parse(py.runPython(`import json, sys
printer = sys.modules['klippy'].kiln_printer
json.dumps(${expr}, default=str)`)),
    wait: (s) => until(now() + s),
    /** One line; resolves with its responses, the last "ok" or "!! ..." */
    gcode: (line) => new Promise((done) => { pending = { lines: [], done }; host.gcode(line); }),
    /** Several lines; stops at the first error */
    async run(text) {
      let out = [];
      for (const l of text.split('\n').map((v) => v.trim()).filter(Boolean)) {
        out = out.concat(await printer.gcode(l));
        if (out.at(-1).startsWith('!!')) break;
      }
      return out;
    },
    exited: host.run('/home/klipper/printer_data/config/printer.cfg'),
  };
  await isReady;
  await printer.wait(2);
  return printer;
}
