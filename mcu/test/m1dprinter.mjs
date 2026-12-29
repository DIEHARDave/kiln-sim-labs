// SPDX-License-Identifier: GPL-3.0-or-later
// The Sovol M1D in Node: its seven boards (src/m1d/, or the owner's own
// printer in public/m1d/: py/m1d/stage_m1d.sh) under Sovol's klippy, in
// lockstep, with the printer around them (src/emu/m1dworld.js). As
// ad5xprinter.mjs; needs --experimental-wasm-jspi.

import fs from 'node:fs';
import path from 'node:path';
import { loadPyodide } from 'pyodide';
import { WasmBoard } from '../../src/emu/wasmboard.js';
import { CanBus } from '../../src/emu/canbus.js';
import { setupKlippyHost } from '../../src/emu/klippyhost.js';
import { M1D_BOARDS, M1dWorld } from '../../src/emu/m1dworld.js';

const SIM = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const OWN = path.join(SIM, 'public/m1d'), CFG = path.join(SIM, 'py/m1d/config');
const own = fs.existsSync(path.join(OWN, 'klippy.zip'));
export const W = own ? OWN : path.join(SIM, 'src/m1d');
export const CONFIG = '/home/sovol/printer_data/config/printer.cfg';

/** klippy and its config (the owner's is in the zip, ours in py/m1d/config/), unpacked at / */
export function unpack(py) {
  py.unpackArchive(new Uint8Array(fs.readFileSync(path.join(W, 'klippy.zip'))), 'zip', { extractDir: '/' });
  if (own) return;
  for (const f of fs.readdirSync(CFG)) if (f.endsWith('.cfg')) py.FS.writeFile(path.join(path.dirname(CONFIG), f), fs.readFileSync(path.join(CFG, f)));
}

/**
 * Boot the printer; resolves once klippy is Ready.
 * @param {object} [o]
 * @param {(s: string) => void} [o.log]
 * @param {(s: string) => void} [o.onResponse]
 * @param {Record<string, string>} [o.files]  files to put in place before the start (path: text)
 */
export async function startPrinter({ log = () => {}, onResponse = () => {}, files = {} } = {}) {
  const modules = {}, boards = {};
  for (const { name, build, uuid } of M1D_BOARDS) {
    modules[build] ??= await WebAssembly.compile(fs.readFileSync(path.join(W, `m1d-${build}.wasm`)));
    boards[name] = await WasmBoard.create({
      name, uuid, module: modules[build],
      factory: (await import(path.join(W, `m1d-${build}.mjs`))).default,
      dict: JSON.parse(fs.readFileSync(path.join(W, `m1d-${build}.dict`))),
      log: (s) => log(`[${name}] ${s}`),
    });
  }
  const can = new CanBus(Object.values(boards));
  const world = new M1dWorld({ boards, can });
  const py = await loadPyodide({ stdout: (s) => !s.startsWith('Stats') && log(`[klippy] ${s}`), stderr: (s) => log(`[klippy!] ${s}`) });
  await py.loadPackage(['cffi', 'jinja2', 'numpy']);
  unpack(py);
  for (const [p, text] of Object.entries(files)) py.FS.writeFile(p, text);

  let ready, failed, pending = null, status = {};
  const isReady = new Promise((r, f) => { ready = r; failed = f; });
  const host = await setupKlippyHost({
    py, files: {}, world, can, boards: Object.values(boards).map((board) => ({ board })),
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
  const now = () => boards.main.parkTime() / 1e9;
  const until = (t) => new Promise((r) => { const i = setInterval(() => { if (now() >= t) { clearInterval(i); r(); } }, 5); });
  const printer = {
    host, world, boards, can, py, now,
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
    exited: host.run(CONFIG),
  };
  await isReady;
  await printer.wait(5);
  return printer;
}
