// HelixScreen, the printer's touch screen, on the page: Kiln's HelixScreen
// built for WebAssembly (py/stage_helix.sh), drawing on a canvas, its
// Moonraker connection going to the simulated printer's (moonshim.ts in the
// Klipper engine's worker). Nothing here is fetched until the screen is
// opened: ~12 MB of program and ~10 MB of its files, compressed.
//
// It needs threads (HelixScreen starts ~90: Web Workers sharing memory), so
// the page must be cross-origin isolated (src/coi.ts), and JSPI for its
// main loop.
//
// Copyright (C) 2026  Hunter Laux
// This file may be distributed under the terms of the GNU GPLv3 license.

import type { KlipperSession } from '../emu/klippersession';
import { DEVICES, type SimDevice } from '../emu/device';
import { calibrationCube, forPrinter, spiralVase } from '../sim/samples';

export interface HelixScreen {
  /** Stop drawing and talking to the printer (the page keeps the module) */
  stop(): void;
}

export interface HelixOptions {
  canvas: HTMLCanvasElement;
  /** Whose image it is from: each printer's has its own build (helix/build.sh) */
  printer: HelixPrinter;
  session: KlipperSession;
  /** Where the build is served (ending in /) */
  base?: string;
  onLog?: (line: string) => void;
  onStage?: (s: string) => void;
}

/** Can this page run it? Threads need cross-origin isolation; the main loop needs JSPI */
export function helixSupported(): { ok: boolean; why?: string } {
  if (!globalThis.crossOriginIsolated) return { ok: false, why: 'the page is not cross-origin isolated (no shared memory for threads)' };
  if (!('Suspending' in WebAssembly)) return { ok: false, why: 'this browser has no JSPI (WebAssembly.Suspending)' };
  return { ok: true };
}

/** Kiln's settings for the printer's image, adjusted for the page */
function pageSettings(kiln: Record<string, unknown>): Record<string, unknown> {
  const s = structuredClone(kiln) as Record<string, any>;
  // setup done (the printer's first boot asks; the page opens on the home screen)
  s.wizard_completed = true;
  if (s.printers?.default) s.printers.default.wizard_completed = true;
  // the canvas is upright (the panel is mounted turned a quarter)
  s.display = { ...(s.display ?? {}), rotate: 0, rotation_probed: true };
  // the mouse needs none of the panel's touch calibration
  if (s.input) { delete s.input.calibration; delete s.input.touch_range; }
  // no first-run tour, no telemetry from the simulator
  s.tour = { completed: true, last_seen_version: 1000 }; // newer than any build's
  s.telemetry_enabled = false;
  // the HelixPrint plugin installs on the printer's host, which the sim
  // hasn't got: its prompt stays away ("Don't ask again")
  s.plugin_install_declined = true;
  return s;
}

// The printers' panel: 4.3 inches across 800x480. Without it HelixScreen takes
// the visitor's own pixel density (SDL's: 96 x devicePixelRatio), and a phone
// gets a denser grid than the printer's, its home page a third empty
const PANEL_DPI = 217;

let started = false;

// Where each printer's build keeps its settings (a browser database each),
// and what its files are called next to the other's (py/stage_helix.sh)
export type HelixPrinter = keyof typeof HOME;
const HOME = { creator5pro: '/data/helixscreen', ad5x: '/data/helixscreen-ad5x', m1d: '/data/helixscreen-m1d' };
const SUFFIX = { creator5pro: '', ad5x: '-ad5x', m1d: '-m1d' };

/**
 * HelixScreen's config directory kept in the browser's IndexedDB: settings,
 * the hardware it has seen, what it has asked, as a printer keeps them on its
 * /data across boots. The page's settings replace the kept file when they
 * change (a new sim release); returns the function that saves the directory,
 * or null where the build or the browser can't keep it.
 */
async function keepConfig(FS: any, CONFIG: string, settings: string): Promise<(() => void) | null> {
  const IDBFS = FS.filesystems?.IDBFS;
  const sync = (load: boolean) => new Promise<void>((ok, fail) => FS.syncfs(load, (e: unknown) => (e ? fail(e) : ok())));
  let kept = false;
  if (IDBFS) {
    try { FS.mount(IDBFS, {}, CONFIG); await sync(true); kept = true; } catch { /* private window: fresh each time */ }
  }
  let rev = 0;
  for (let i = 0; i < settings.length; i++) rev = (rev * 31 + settings.charCodeAt(i)) | 0;
  const mark = `${CONFIG}/.kiln-sim-settings`;
  let had = '';
  try { had = FS.readFile(mark, { encoding: 'utf8' }); } catch { /* first visit */ }
  if (had !== String(rev)) {
    FS.writeFile(`${CONFIG}/settings.json`, settings);
    FS.writeFile(mark, String(rev));
  }
  // HelixScreen counts its starts in the config folder and clears the
  // count when it shuts down; three in two minutes and it starts in safe
  // mode (no plugins, the default home). A page reload never shuts it
  // down and nothing restarts it after a crash here, so every start is a
  // first one
  for (const f of ['.crash_restart_count', 'safe_mode.flag']) {
    try { FS.unlink(`${CONFIG}/${f}`); } catch { /* not there */ }
  }
  if (!kept) return null;
  let busy = false;
  return () => {
    if (busy) return;
    busy = true;
    sync(false).catch(() => {}).finally(() => { busy = false; });
  };
}

const BOOTED_AGO = 3 * 86400 + 5 * 3600; // the host has been up a few days

/**
 * What HelixScreen reads of the printer's host that a browser hasn't got:
 * the board (/proc/device-tree, /proc/cpuinfo, the eMMC in /sys) for About,
 * the uptime, and a USB stick in its port with a few sliced files on it
 */
function simHost(FS: any, device: SimDevice) {
  const put = (p: string, data: string | Uint8Array) => {
    FS.mkdirTree(p.slice(0, p.lastIndexOf('/')));
    FS.writeFile(p, data);
  };
  put('/proc/device-tree/compatible', device.compatible);
  put('/proc/device-tree/model', `${device.name}\0`);
  if (device.id === 'm1d') put('/proc/cpuinfo', `${[0, 1, 2, 3].map((i) => `processor\t: ${i}\nBogoMIPS\t: 48.00\nCPU implementer\t: 0x41\nCPU part\t: 0xd03\n`).join('\n')}\nHardware\t: sun50iw9\n`);
  else put('/proc/cpuinfo', `system type\t\t: X2600\nmachine\t\t\t: ${device.name}\nprocessor\t\t: 0\ncpu model\t\t: Ingenic XBurst V0.0  FPU V0.0\nBogoMIPS\t\t: 1196.85\n\nprocessor\t\t: 1\ncpu model\t\t: Ingenic XBurst V0.0  FPU V0.0\nBogoMIPS\t\t: 1196.85\n`);
  put('/proc/cmdline', 'console=ttyS3,115200 mem=256M rootwait\n');
  put('/proc/uptime', `${BOOTED_AGO}.00 ${BOOTED_AGO}.00\n`);
  put('/sys/block/mmcblk0/size', '15269888\n');
  put('/sys/block/mmcblk0/device/type', 'MMC\n');
  put('/sys/block/mmcblk0/device/name', '8GTF4R\n');
  put('/sys/block/mmcblk0/device/manfid', '0x000015\n');
  // the stick: sliced files the printer can copy and print
  const [cx, cy] = device.center;
  put('/media/usb0/usb_cube_15mm.gcode', forPrinter(device.id, calibrationCube(cx, cy, 15, 15)));
  put('/media/usb0/usb_vase.gcode', forPrinter(device.id, spiralVase(cx, cy, 20, 30)));
  put('/media/usb0/projects/usb_cube_10mm.gcode', forPrinter(device.id, calibrationCube(cx, cy, 10, 3)));
}

/**
 * SDL's canvas as the printer's panel: its picture kept after the browser
 * has shown it (the 3D model's touchscreen copies it, src/view/touchscreen.ts),
 * and always the same size. SDL makes its window as large as the canvas is on
 * the page whenever the browser's window changes: HelixScreen then laid
 * itself out smaller, and at 0 x 0 with its card folded. So the resize
 * listeners its program (helix-screen*.mjs) adds to the window stay out.
 */
export function asPanel(canvas: HTMLCanvasElement, win: Window = window,
                        fromHelix = () => /helix-screen/.test(new Error().stack ?? '')): void {
  const getContext = canvas.getContext.bind(canvas) as (type: string, attrs?: object) => unknown;
  canvas.getContext = ((type: string, attrs?: object) =>
    getContext(type, type.startsWith('webgl') ? { ...attrs, preserveDrawingBuffer: true } : attrs)) as typeof canvas.getContext;
  const add = win.addEventListener as (...a: unknown[]) => void;
  win.addEventListener = ((type: string, ...rest: unknown[]) => {
    if (type !== 'resize' || !fromHelix()) add.call(win, type, ...rest);
  }) as typeof win.addEventListener;
}

export async function startHelixScreen(o: HelixOptions): Promise<HelixScreen> {
  if (started) throw new Error('HelixScreen runs once per page');
  started = true;
  const base = o.base ?? `${import.meta.env.BASE_URL}helix/`;
  const suffix = SUFFIX[o.printer], home = HOME[o.printer];
  o.onStage?.('Loading HelixScreen…');
  const [factory, index, blob, kiln] = await Promise.all([
    import(/* @vite-ignore */ `${base}helix-screen${suffix}.mjs`).then((m) => m.default),
    fetch(`${base}helix-assets${suffix}.json`).then((r) => r.json() as Promise<[string, number, number][]>),
    fetch(`${base}helix-assets${suffix}.bin`).then((r) => r.arrayBuffer()),
    fetch(`${base}settings${suffix}.json`).then((r) => r.json()),
  ]);
  const bytes = new Uint8Array(blob);

  // Its WebSocket (wasm/wasm_ws_client.cpp): frames to and from the worker's
  // Moonraker; the main loop takes the queued events between frames
  const events: string[] = [];
  let live = true;
  o.session.onMoon = (e) => { if (live) events.push(`${e.client}\x01${e.ev}\x01${e.text ?? ''}`); };
  const helixWs = {
    // only the sim's Moonraker answers: any other printer's address is a
    // refused connection, as its HTTP requests are (below)
    open: (id: number, url?: string) => {
      const host = /^wss?:\/\/([^/]+)/.exec(url ?? 'ws://127.0.0.1:7125')?.[1] ?? '';
      if (host !== '127.0.0.1:7125' && host !== 'localhost:7125') { events.push(`${id}\x01c\x01`); return; }
      o.session.moon(id, 'open');
    },
    send: (id: number, text: string) => o.session.moon(id, 'send', text),
    close: (id: number) => o.session.moon(id, 'close'),
    take: () => (live ? events.shift() ?? null : null),
  };

  // its HTTP requests (wasm/wasm_http.cpp): REST, files and thumbnails, to
  // the same Moonraker. A request to anywhere else gets no answer, as a
  // refused connection
  const helixHttp = {
    request(method: string, url: string, contentType: string, body: Uint8Array,
            done: (status: number, type: string, bytes: Uint8Array | null) => void) {
      const host = /^https?:\/\/([^/]+)/.exec(url)?.[1] ?? '';
      if (!live || (host !== '127.0.0.1:7125' && host !== 'localhost:7125')) return done(0, '', null);
      o.session.http(method, url, contentType, body).then((r) => done(r.status, r.type, r.body), () => done(0, '', null));
    },
  };

  o.onStage?.('Starting HelixScreen…');
  const M = await factory({
    canvas: o.canvas,
    helixWs,
    helixHttp,
    print: (t: string) => o.onLog?.(t),
    printErr: (t: string) => o.onLog?.(t),
    preRun: [(m: { FS: any; ENV: Record<string, string> }) => {
      const FS = m.FS;
      for (const [rel, off, len] of index) {
        const p = `/helix/${rel}`;
        FS.mkdirTree(p.slice(0, p.lastIndexOf('/')));
        FS.writeFile(p, bytes.subarray(off, off + len));
      }
      // as Kiln's S70helixscreen: data, config and cache directories
      FS.mkdirTree(`${home}/config`);
      FS.mkdirTree(`${home}/cache`);
      Object.assign(m.ENV, {
        HOME: home,
        HELIX_DATA_DIR: '/helix',
        HELIX_CONFIG_DIR: `${home}/config`,
        HELIX_CACHE_DIR: `${home}/cache`,
        HELIX_DISABLE_AUTO_UPDATES: '1',
        // keys typed elsewhere on the page stay there
        SDL_EMSCRIPTEN_KEYBOARD_ELEMENT: `#${o.canvas.id}`,
      });
      simHost(FS, DEVICES[o.printer]);
      FS.chdir('/helix');
    }],
  });
  // the host's uptime, as /proc/uptime has it (the clock tile, About)
  const booted = performance.now() / 1000 - BOOTED_AGO;
  const uptime = setInterval(() => {
    if (!live) return clearInterval(uptime);
    const t = (performance.now() / 1000 - booted).toFixed(2);
    try { M.FS.writeFile('/proc/uptime', `${t} ${t}\n`); } catch { /* gone */ }
  }, 1000);
  // the config directory outlives the page, as the printer's /data does
  const save = await keepConfig(M.FS, `${home}/config`, JSON.stringify(pageSettings(kiln), null, 2));
  if (save) {
    const saving = setInterval(() => (live ? save() : clearInterval(saving)), 5000);
    addEventListener('pagehide', () => { if (live) save(); });
  }
  o.onStage?.('');
  asPanel(o.canvas);
  Promise.resolve().then(() => M.callMain(['--moonraker', 'ws://127.0.0.1:7125', '--skip-splash', '--dpi', `${PANEL_DPI}`,
    '-s', `${o.canvas.width}x${o.canvas.height}`]))
    .catch((e: unknown) => o.onLog?.(`HelixScreen stopped: ${e}`));
  return {
    stop() { if (live) save?.(); live = false; o.session.onMoon = null; },
  };
}
