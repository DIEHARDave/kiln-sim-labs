// SPDX-License-Identifier: GPL-3.0-or-later
// The Sovol M1D in Node with its firmware files on seven emulated boards
// (QEMU in wasm), their klippy in lockstep and the printer around them: for
// m1dfirmware.mjs and heads.mjs. The files are py/m1d/stage_firmware.sh's or
// py/m1d/stage_kiln.sh's; needs --experimental-wasm-jspi.
//
// Copyright (C) 2026  Hunter Laux

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadPyodide } from 'pyodide';
import { setupKlippyHost } from '../../src/emu/klippyhost.js';
import { M1D_QEMU, M1dBoard, M1dBus, M1dQemuWorld } from '../../src/emu/m1dqemu.js';

const SIM = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CONFIG = '/home/sovol/printer_data/config';

/**
 * Boot the printer; resolves a second after klippy is Ready.
 * @param {object} [o]
 * @param {string} [o.dir]  what the staging script made
 * @param {string} [o.qemu]  qemu-system-arm.js
 * @param {string} [o.config]  a folder: another printer.cfg and its includes
 * @param {string[]} [o.files]  G-code files for the printer
 * @param {(s: string) => void} [o.log]  klippy's and the boards' output
 * @param {(s: string) => void} [o.onResponse]  every G-code response line
 * @param {(why: string) => void} [o.onEnd]  klippy ended or didn't start
 * @param {(why: string) => void} [o.onShutdown]  klippy shut down with no line running; default onEnd
 */
export async function startFirmware({
  dir = path.join(SIM, 'build/m1d-firmware'), qemu = path.join(SIM, 'public/qemu/qemu-system-arm.js'), config, files = [],
  log = () => {}, onResponse = () => {}, onEnd = (why) => { throw new Error(why); }, onShutdown = onEnd,
} = {}) {
  for (const [f, how] of [[path.join(dir, 'mcu.bin'), 'py/m1d/stage_firmware.sh or stage_kiln.sh'], [qemu, 'qemu/wasm/build.sh']]) {
    if (!fs.existsSync(f)) throw new Error(`no ${f}: ${how} makes it`);
  }
  const factory = (await import(pathToFileURL(path.resolve(qemu)).href)).default;
  const wasm = await WebAssembly.compile(fs.readFileSync(qemu.replace(/\.js$/, '.wasm')));
  const boards = {};
  for (const name of Object.keys(M1D_QEMU)) {
    boards[name] = await M1dBoard.boot({
      name, factory, firmware: fs.readFileSync(path.join(dir, `${name}.bin`)),
      instantiate: async (imports) => ({ module: wasm, instance: await WebAssembly.instantiate(wasm, imports) }),
      log: (s) => log(`[${name}] ${s}`),
    });
  }
  const can = new M1dBus(Object.values(boards));
  const world = new M1dQemuWorld({ boards, can });
  const now = () => boards.main.parkTime() / 1e9;

  const out = (s) => {
    if (s.startsWith('Stats')) return;
    log(`[klippy] ${s}`);
    if (/^(Config error|MCU error)/.test(s)) setTimeout(() => onEnd('klippy did not start'), 500);
  };
  const py = await loadPyodide({ stdout: out, stderr: out });
  await py.loadPackage(['cffi', 'jinja2', 'numpy']);
  py.unpackArchive(new Uint8Array(fs.readFileSync(path.join(dir, 'klippy.zip'))), 'zip', { extractDir: '/' });
  if (config) {
    for (const f of py.FS.readdir(CONFIG)) if (f.endsWith('.cfg')) py.FS.unlink(`${CONFIG}/${f}`);
    for (const f of fs.readdirSync(config)) if (f.endsWith('.cfg')) py.FS.writeFile(`${CONFIG}/${f}`, fs.readFileSync(path.join(config, f)));
  }
  py.FS.mkdirTree('/home/sovol/printer_data/gcodes');
  for (const f of files) py.FS.writeFile(`/home/sovol/printer_data/gcodes/${path.basename(f)}`, fs.readFileSync(f));

  let ready, pending = null;
  const isReady = new Promise((r) => { ready = r; });
  const host = await setupKlippyHost({
    py, files: {}, world, can, boards: Object.values(boards).map((board) => ({ board })),
    onResponse: (s) => {
      onResponse(s);
      if (s.includes('Klipper state: Ready')) ready();
      if (s.includes('Klipper state: Shutdown') && !pending) onShutdown('klippy shut down');
      if (!pending) return;
      pending.lines.push(s);
      if (s === 'ok' || s.startsWith('ok ') || s.startsWith('!!')) { const p = pending; pending = null; p.done(p.lines); }
    },
  });
  const wait = async (s) => { for (const end = now() + s; now() < end;) await new Promise((r) => setTimeout(r, 5)); };
  const ended = (r) => onEnd(`klippy ended (${r})`);
  host.run(`${CONFIG}/printer.cfg`).then(ended, ended);
  const limit = setTimeout(() => onEnd('klippy is not ready'), 180000);
  await isReady;
  clearTimeout(limit);
  await wait(1);
  return {
    host, world, boards, py,
    /** printer time, s */
    now,
    /** wait for `s` seconds of printer time */
    wait,
    /** send one line; resolves with its responses, the last "ok" or "!! ..." */
    gcode: (line) => new Promise((done) => { pending = { lines: [], done }; host.gcode(line); }),
    /** a Klipper object's status */
    status: (o) => JSON.parse(py.runPython(`import json, sys
_p = sys.modules['klippy'].kiln_printer
json.dumps(_p.lookup_object(${JSON.stringify(o)}).get_status(_p.get_reactor().monotonic()), default=str)`)),
  };
}
