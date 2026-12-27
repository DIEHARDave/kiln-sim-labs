// The Peripherals card: the hardware plugged into the printer's host
// besides its boards. A card reader: a PN532 on a USB-serial adapter, or a
// LaneTag Bridge (a PN532 and a scale on USB; src/emu/pn532.js), with a tag
// to lay on it and a weight for the scale. A Flashforge VDS dryer
// (src/emu/vds.js). A USB camera: the chamber from the 3D view, served as
// Kiln serves a camera (server/camera.py). The AD5X's IFS (src/emu/
// ad5xifs.js): its cable, its power, its spools. And the delta's level switch
// (its Z probe) plugged in or not: unplugged, Kiln OS's config turns
// probing off as on a printer without one (_KILN_PROBE enabled: False).
// The V400's accelerometer (src/emu/adxlfeed.ts): an ADXL345 on a USB board.
// The Snapmaker U1's own: its four spools and their RFID tags, its build
// plate, its top cover (src/emu/u1world.js, qemu/hw/arm/kiln_u1.c).
//
// Hardware only: the Klipper add-ons that use it are not part of the
// simulator; they go on top (py/stage.sh: KILN_SIM_ADDONS).
//
// This file may be distributed under the terms of the GNU GPLv3 license.

import type { Card } from './cards';
import { ADXL_PATH } from './emu/adxlfeed';
import { ntag215, openspoolNdef, uidFor } from './emu/pn532.js';
import { store, stored } from './storage';

export interface PeripheralState {
  reader: boolean;          // a card reader is part of this printer
  bridge: boolean;          // ... and it is a LaneTag Bridge (USB, with a scale), not a PN532 on a USB-serial adapter
  weight: number;           // grams on the bridge's scale
  plugged: boolean;         // ... and plugged in
  tag: string | null;       // the tag on it (TAGS' id)
  written: Record<string, string>; // TAGS' id -> what klippy wrote on that tag: its memory, in hex
  camera: boolean;          // a USB camera plugged in
  probe: boolean;           // the level switch (Z probe) plugged in (PROBE_PRINTERS)
  adxl: boolean;            // the accelerometer board on this printer (ADXL_PRINTERS)
  adxlPlugged: boolean;     // ... its USB cable in (the emulated board)
  vds: boolean;             // a Flashforge VDS dryer is part of this printer
  vdsPlugged: boolean;      // ... and plugged in
  vdsRoom: number;          // the room's humidity (%), where an idle chamber creeps back to
  vdsFast: boolean;         // the dryer's clock at 60x the printer's (an 8 h run in 8 min)
  vdsFaults: string[];      // each chamber's fault (src/emu/vds.js FAULTS, '' none)
  ifsPlugged: boolean;      // the AD5X's IFS: its cable in (IFS_PRINTERS)
  ifsPowered: boolean;      // ... on
  ifsSpools: number;        // ... a spool on channel n+1: bit n
  ifsFault: string;         // ... what is wrong with it (src/emu/ad5xifs.js IFS_FAULTS, '' nothing)
  hat: boolean;             // the U1's top cover on (U1_PRINTERS)
  plate: boolean;           // ... its build plate on the bed (off for its XYZ offset calibration)
  u1Lanes: string[];        // ... its lanes (T0-T3): 'loaded' (to the head), 'in' (at the port), 'out'
  u1Tags: (string | null)[]; // ... the tag on each lane's spool: U1_TAGS' id, 'dump' (u1Dumps), null none
  u1Dumps: (string | null)[]; // ... a tag dump file per lane (base64: 1024 bytes MIFARE Classic 1K, 540 NTAG215)
}
/** A tag on a U1 spool, as the reader chips' model takes it (py/u1/host/spidev.py) */
export interface U1Tag { id: string; kind: 'm1' | 'ntag'; uid: number[]; memory: Uint8Array }
export interface TagImage { uid: number[]; memory: Uint8Array }

export const READER_PATH = '/dev/ttyUSB0';
export const BRIDGE_PATH = '/dev/ttyACM0'; // a USB CDC device
/** The card reader's port */
export const readerPath = (s: PeripheralState): string => (s.bridge ? BRIDGE_PATH : READER_PATH);
/**
 * The camera's stream in `img` only while it is on screen: an open stream
 * keeps server/'s camera "watched", and the page renders the chamber
 * often only then (main.ts cameraFeed). Returns a refresh, for when `on`
 * changes; no picture yet (the first frames, or server/'s camera
 * restarting): tried again in 2 s.
 */
function whileShown(img: HTMLImageElement, on: () => boolean): () => void {
  let shown = false;
  const refresh = () => {
    const want = on() && shown;
    if (want && !img.getAttribute('src')) img.src = `/kiln-camera/webcam/stream?t=${Date.now()}`;
    else if (!want && img.getAttribute('src')) img.removeAttribute('src');
  };
  new IntersectionObserver((es) => { shown = es[es.length - 1].isIntersecting; refresh(); }).observe(img);
  img.addEventListener('error', () => { img.removeAttribute('src'); setTimeout(refresh, 2000); });
  return refresh;
}

// the printers with a USB camera here (Kiln's camera feature as its FLSun
// images run it)
const CAMERA_PRINTERS = ['flsunt1', 'flsunv400'];
export const hasCamera = (printer: string): boolean => CAMERA_PRINTERS.includes(printer);
// the Flashforge VDS dryer: the Creator 5 has its socket (/dev/ttyS3, the
// UART its stock screen drives it on); elsewhere a USB to RS-485 adapter
// (a CH340: /dev/ttyUSB*, after the card reader's PN532 adapter)
export function vdsPath(s: PeripheralState, printer: string): string {
  return printer === 'creator5pro' ? '/dev/ttyS3' : s.reader && !s.bridge ? '/dev/ttyUSB1' : '/dev/ttyUSB0';
}
const VDS_FAULTS: [string, string][] = [['', 'None'], ['humidity', 'Humidity sensor'], ['thermistor', 'Thermistor'],
  ['temperature', 'Temperature'], ['fan', 'Fan']];
// printers whose Kiln config has the probe guard (_KILN_PROBE)
export const PROBE_PRINTERS = ['flsunt1', 'flsunv400'];
// printers with an accelerometer board to plug in: the V400's ADXL345 sits on
// a USB board of its own (an STM32F103 running Klipper, the chip on SPI1,
// PA4 its chip select), not on the mainboard. On Kiln OS's config, with a dump
// of FLSun's firmware (src/adxlflash.ts), the board is emulated: Kiln checks it
// at start, offers its own firmware and flashes it, as on the printer. Else it
// is Klipper's code in WebAssembly (mcu/build.sh adxl), set up below
export const ADXL_PRINTERS = ['flsunv400'];
// the Snapmaker U1, whose card has only its own hardware
const U1_PRINTERS = ['u1'];
// printers with an IFS on a port of their own (py/kiln_ad5x_config.py)
const IFS_PRINTERS = ['ad5x'];
const IFS_PATH = '/dev/ad5x-ifs';
const IFS_READY = 5; // src/emu/ad5xifs.js STATE_READY
const IFS_FAULTS: [string, string][] = [['', 'No fault'], ...[1, 2, 3, 4].map((n): [string, string] => [`jam${n}`, `Channel ${n} jams`]),
  ['home', 'Can\'t home']];

// Spools' tags as their makers' writers leave them (OpenSpool), and a
// blank one to write
export const TAGS: { id: string; label: string; spool?: Record<string, string | number> }[] = [
  { id: 'pla-red', label: 'PLA red (OpenSpool)',
    spool: { type: 'PLA', color_hex: 'E53935', brand: 'Generic', min_temp: 190, max_temp: 220, bed_min_temp: 50, bed_max_temp: 60, weight: 1000 } },
  { id: 'petg-black', label: 'PETG black (OpenSpool)',
    spool: { type: 'PETG', color_hex: '1A1A1A', brand: 'Generic', min_temp: 230, max_temp: 250, bed_min_temp: 70, bed_max_temp: 80, weight: 1000 } },
  { id: 'pla-silk-gold', label: 'PLA Silk gold (OpenSpool)',
    spool: { type: 'PLA', subtype: 'Silk', color_hex: 'D4AF37', brand: 'Generic', min_temp: 200, max_temp: 230, bed_min_temp: 50, bed_max_temp: 60, weight: 1000 } },
  { id: 'blank', label: 'Blank NTAG215' },
];

// The U1's spools. Its reader takes MIFARE Classic 1K tags that carry
// Snapmaker's signature, so none made here passes: only a dump of a real one
export const U1_TAGS: { id: string; label: string }[] = [
  ...TAGS.filter((t) => t.spool).map((t) => ({ id: t.id, label: `${t.label.split(' (')[0]} (OpenSpool NTAG215)` })),
  { id: 'm1-other', label: 'MIFARE Classic, not Snapmaker\'s (factory keys)' },
  { id: 'dump', label: 'Tag dump file (.bin)' },
];
const U1_COLORS = [0x1d1e21, 0xf4c21b, 0xf1efe8, 0xe0262a]; // the model's spools (src/view/u1.ts)
const U1_DEFAULT_TAGS = ['petg-black', null, null, 'pla-red'];
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** The tag on a U1 lane's spool, null none (or no spool) */
export function u1TagImage(s: PeripheralState, lane: number): U1Tag | null {
  const id = s.u1Tags[lane];
  if (!id || s.u1Lanes[lane] === 'out') return null;
  if (id === 'dump') {
    const b = s.u1Dumps[lane];
    if (!b) return null;
    const m = fromB64(b);
    return m.length === 1024 ? { id: `dump-${lane}`, kind: 'm1', uid: Array.from(m.slice(0, 4)), memory: m }
      : { id: `dump-${lane}`, kind: 'ntag', uid: [...m.slice(0, 3), ...m.slice(4, 8)], memory: m };
  }
  if (id === 'm1-other') {
    // a MIFARE Classic 1K as it comes: block 0 the UID, its BCC, SAK 08, ATQA 0400;
    // every trailer the factory's (keys FF..FF, access FF0780)
    const uid = uidFor(`${id}-${lane}`).slice(1, 5);
    const m = new Uint8Array(1024);
    m.set([...uid, uid[0] ^ uid[1] ^ uid[2] ^ uid[3], 0x08, 0x04, 0x00], 0);
    for (let sec = 0; sec < 16; sec++) m.set([...Array(6).fill(0xff), 0xff, 0x07, 0x80, 0x69, ...Array(6).fill(0xff)], sec * 64 + 48);
    return { id: `${id}-${lane}`, kind: 'm1', uid, memory: m };
  }
  const t = tagImage(id);
  return t ? { id, kind: 'ntag', uid: t.uid, memory: t.memory } : null;
}
/** What the worker needs for the U1 (undefined: not this printer): at power on */
export function u1Setup(s: PeripheralState, printer: string) {
  return U1_PRINTERS.includes(printer)
    ? { hat: s.hat, plate: s.plate, lanes: s.u1Lanes.slice(), tags: [0, 1, 2, 3].map((i) => u1TagImage(s, i)) } : undefined;
}
/** The model's spools: a lane's spool in its tag's color (the model's own without one), null none */
export function u1SpoolColors(s: PeripheralState): (number | null)[] {
  return [0, 1, 2, 3].map((i) => {
    if (s.u1Lanes[i] === 'out') return null;
    const hex = TAGS.find((t) => t.id === s.u1Tags[i])?.spool?.color_hex;
    return typeof hex === 'string' ? parseInt(hex, 16) : U1_COLORS[i];
  });
}

const key = (printer: string) => `kiln-sim.peripherals.${printer}`;

export function loadPeripherals(printer: string): PeripheralState {
  let s: Record<string, unknown> = {};
  try {
    s = JSON.parse(stored(key(printer)) ?? '{}') ?? {};
  } catch { /* nothing saved, or not ours: the defaults */ }
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  const text = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
  const faults = list(s.vdsFaults), lanes = list(s.u1Lanes), dumps = list(s.u1Dumps);
  return {
    reader: !!s.reader, bridge: !!s.bridge, weight: Math.max(0, Number(s.weight) || 0), plugged: s.plugged !== false,
    tag: typeof s.tag === 'string' ? s.tag : null, written: writtenTags(s.written), camera: !!s.camera, probe: s.probe !== false,
    adxl: !!s.adxl, adxlPlugged: s.adxlPlugged !== false, vds: !!s.vds, vdsPlugged: s.vdsPlugged !== false, vdsRoom: Number(s.vdsRoom) || 45, vdsFast: !!s.vdsFast,
    vdsFaults: [0, 1].map((i) => text(faults[i]) ?? ''),
    ifsPlugged: s.ifsPlugged !== false, ifsPowered: s.ifsPowered !== false,
    ifsSpools: typeof s.ifsSpools === 'number' ? s.ifsSpools & 15 : 0b0111, // new: channels 1 to 3
    ifsFault: typeof s.ifsFault === 'string' ? s.ifsFault : '',
    hat: !!s.hat, plate: s.plate !== false,
    u1Lanes: [0, 1, 2, 3].map((i) => (['loaded', 'in', 'out'].includes(lanes[i] as string) ? lanes[i] as string : 'loaded')),
    u1Tags: [0, 1, 2, 3].map((i) => (Array.isArray(s.u1Tags)
      ? U1_TAGS.find((t) => t.id === (s.u1Tags as unknown[])[i])?.id ?? null : U1_DEFAULT_TAGS[i])),
    u1Dumps: [0, 1, 2, 3].map((i) => text(dumps[i])),
  };
}
const TAG_BYTES = ntag215(uidFor(''), []).length;
function writtenTags(v: unknown): Record<string, string> {
  return Object.fromEntries(Object.entries(v ?? {}).filter(([id, hex]) => TAGS.some((t) => t.id === id)
    && typeof hex === 'string' && hex.length === TAG_BYTES * 2 && /^[0-9a-f]*$/.test(hex)));
}
function save(printer: string, s: PeripheralState): void {
  store(key(printer), JSON.stringify(s));
}

/** kiln-sim-peripherals.cfg for these peripherals ('' : none): the hardware
 * the printer's config itself has to know about */
export function peripheralsConfig(s: PeripheralState, printer: string, kilnConfig: boolean, adxlEmulated = false): string {
  const out: string[] = [];
  if (!s.probe && kilnConfig && PROBE_PRINTERS.includes(printer)) out.push(
    '# The page\'s Peripherals card: the level switch unplugged. Probing off, as',
    '# Kiln OS has it on a printer without one (local.cfg): probe moves and new',
    '# meshes are refused, PRINT_START prints on the saved default mesh',
    '[gcode_macro _KILN_PROBE]',
    'variable_enabled: False',
    '',
  );
  if (adxlSetup(s, printer) && !adxlEmulated) out.push(
    '# The page\'s Peripherals card: the accelerometer board plugged in, set up as',
    '# FLSun\'s adxl345.cfg has it',
    '[mcu adxl345Mcu]',
    `serial: ${ADXL_PATH}`,
    '',
    '[adxl345]',
    'cs_pin: adxl345Mcu:PA4',
    'spi_bus: spi1',
    '',
    '[resonance_tester]',
    'accel_chip: adxl345',
    'probe_points: 0, 0, 20',
    '',
  );
  return out.join('\n');
}

/** The accelerometer board is on this printer */
export const adxlSetup = (s: PeripheralState, printer: string): boolean => s.adxl && ADXL_PRINTERS.includes(printer);

/** What the worker needs for the card reader (undefined: none) */
export function readerSetup(s: PeripheralState) {
  return s.reader ? { path: readerPath(s), plugged: s.plugged, tag: tagImage(s.tag, s.written), bridge: s.bridge, weight: s.weight }
    : undefined;
}

/** What the worker needs for the VDS (undefined: none) */
export function vdsSetup(s: PeripheralState, printer: string) {
  return s.vds
    ? { path: vdsPath(s, printer), socket: printer === 'creator5pro', plugged: s.vdsPlugged, roomRh: s.vdsRoom, rate: s.vdsFast ? 60 : 1, faults: s.vdsFaults.slice() }
    : undefined;
}

/** What the worker needs for the AD5X's IFS (undefined: not its printer) */
export function ifsSetup(s: PeripheralState, printer: string) {
  return IFS_PRINTERS.includes(printer)
    ? { path: IFS_PATH, plugged: s.ifsPlugged, powered: s.ifsPowered, spools: s.ifsSpools, fault: s.ifsFault } : undefined;
}

/** The tag `id` as it was last written, else as a new one holds it (null: none) */
export function tagImage(id: string | null, written: Record<string, string> = {}): TagImage | null {
  const t = TAGS.find((x) => x.id === id);
  if (!t) return null;
  const uid = uidFor(t.id);
  const hex = written[t.id];
  return { uid, memory: hex ? Uint8Array.from(hex.match(/../g)!, (b) => parseInt(b, 16))
    : ntag215(uid, t.spool ? openspoolNdef(t.spool as never) : []) };
}

/** klippy wrote `tag`: it holds that from now on. Its id (null: not one of TAGS) */
export function keepTag(printer: string, s: PeripheralState, tag: TagImage): string | null {
  const t = TAGS.find((x) => uidFor(x.id).join() === Array.from(tag.uid).join());
  if (!t) return null;
  s.written[t.id] = Array.from(tag.memory, (b) => b.toString(16).padStart(2, '0')).join('');
  save(printer, s);
  return t.id;
}

export interface PeripheralsHooks {
  printer: string;                       // the printer's profile id
  kilnConfig: boolean;                   // it runs Kiln OS's config
  canRestart(): boolean;                 // asks first while a print runs
  plug(on: boolean): void;               // live, when the printer runs
  setTag(tag: TagImage | null): void;    // live
  setWeight(grams: number): void;        // live: the bridge's scale
  setCamera(on: boolean): void;          // live
  plugVds(on: boolean): void;            // live
  setVdsFault(chamber: number, fault: string): void; // live
  setVdsRoom(rh: number): void;          // live
  setVdsRate(rate: number): void;        // live
  plugIfs(on: boolean): void;            // live
  setIfsPower(on: boolean): void;        // live
  setIfsFault(fault: string): void;      // live
  setIfsSpool(lane: number, on: boolean): void; // live
  setU1Hat(on: boolean): void;           // live: the U1's top cover
  setU1Plate(on: boolean): void;         // live: ... its build plate
  setU1Lane(lane: number, state: string): void; // live: ... a lane's spool in, out, run out
  setU1Tag(lane: number, tag: U1Tag | null): void; // live: ... the tag on it
  u1Spools(colors: (number | null)[]): void; // the model's spools
  adxlEmulated: Promise<boolean>;        // the accelerometer board is emulated (its cable and firmware rows)
  plugAdxl(on: boolean): void;           // live
  rollbackAdxl(): void;                  // Kiln's own rollback to FLSun's firmware, from its backup
  renewAdxl(): Promise<void>;            // the board as shipped, its flash and Kiln's backup forgotten
  server: Promise<boolean>;              // server/ runs (the camera needs its camera.py)
}

export interface VdsChamberView { state: number; paused: boolean; temp: number; shown: number; rh: number; target: number;
  humidityMode: boolean; total: number; fault: string; remaining: number }
export interface VdsView { version: string; boot: boolean; chambers: VdsChamberView[]; log: string[] }

export interface IfsLaneView { lane: number; loaded: boolean; ranOut: boolean; tip: number; state: number; chan: number }

export interface AdxlState { present?: boolean; version?: string; state?: string }

export interface PeripheralsView {
  /** The IFS's channels, and filament at the head's sensor (session.onIfs) */
  ifs(lanes: IfsLaneView[], head: boolean): void;
  /** klippy wrote the tag on the reader (session.onTagWrite) */
  tagWritten(tag: TagImage): void;
  /** The VDS's chambers as the dryer sees them (session.onVds) */
  vds(v: VdsView): void;
  /** What Kiln's check of the accelerometer board found (/run/kiln/adxl.json) */
  adxl(state: AdxlState): void;
  /** Its flash's output on the touchscreen (null: over) */
  adxlLog(line: string | null): void;
  /** The U1's top cover's fans (rpm: exhaust, filter; session.onWorld) */
  u1Fans(rpm: number[]): void;
  /** The U1's lanes: filament at each head's switch (session.onWorld) */
  u1Lanes(atSwitch: boolean[]): void;
}

export function peripheralsCard(card: Card, state: PeripheralState, h: PeripheralsHooks): PeripheralsView {
  const api: PeripheralsView = { vds: () => {}, ifs: () => {}, tagWritten: () => {}, adxl: () => {}, adxlLog: () => {}, u1Fans: () => {}, u1Lanes: () => {} };
  const body = card.body;
  body.classList.add('periph');
  // the switch is a pin; what follows from it is Kiln OS's config's
  const probeRow = h.kilnConfig && PROBE_PRINTERS.includes(h.printer);
  const status = () => {
    const parts = [];
    if (state.reader) {
      if (state.bridge && state.weight) parts.push(`${state.weight} g`);
      parts.push(!state.plugged ? 'reader unplugged'
        : state.tag ? `tag: ${TAGS.find((t) => t.id === state.tag)?.label.split(' (')[0] ?? state.tag}` : 'reader, no tag');
    }
    if (state.camera && hasCamera(h.printer)) parts.push('camera');
    if (state.vds) parts.push(state.vdsPlugged ? 'VDS' : 'VDS unplugged');
    if (!state.probe && probeRow) parts.push('no level switch');
    if (adxlSetup(state, h.printer)) parts.push(state.adxlPlugged ? 'ADXL345' : 'ADXL345 unplugged');
    if (IFS_PRINTERS.includes(h.printer)) {
      const n = [0, 1, 2, 3].filter((c) => state.ifsSpools & (1 << c)).length;
      parts.push(!state.ifsPlugged ? 'IFS unplugged' : !state.ifsPowered ? 'IFS off' : `IFS, ${n} spool${n === 1 ? '' : 's'}${state.ifsFault ? ', fault' : ''}`);
    }
    if (U1_PRINTERS.includes(h.printer)) {
      const n = state.u1Lanes.filter((l) => l !== 'out').length;
      parts.push(`${n} spool${n === 1 ? '' : 's'}`, state.hat ? 'top cover' : 'no top cover');
      if (!state.plate) parts.push('plate off');
    }
    card.setStatus(parts.join(', ') || 'none');
  };
  const row = (label: string, control: HTMLElement, note = '') => {
    const r = document.createElement('div');
    r.className = 'set-row';
    const l = document.createElement('span');
    l.className = 'set-label';
    l.textContent = label;
    r.append(l, control);
    if (note) {
      const n = document.createElement('small');
      n.textContent = note;
      r.appendChild(n);
    }
    body.appendChild(r);
    return r;
  };
  const seg = (options: [string, string][], value: () => string, pick: (v: string) => void, label: string) => {
    const s = document.createElement('span');
    s.className = 'card-seg';
    s.setAttribute('role', 'radiogroup');
    s.setAttribute('aria-label', label);
    const mark = () => s.querySelectorAll('button').forEach((b) => {
      const on = b.dataset.v === value();
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', String(on));
    });
    for (const [v, text] of options) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.v = v;
      b.textContent = text;
      b.setAttribute('role', 'radio');
      b.addEventListener('click', () => { pick(v); mark(); });
      s.appendChild(b);
    }
    mark();
    return s;
  };

  // the U1: its own hardware, nothing else
  if (U1_PRINTERS.includes(h.printer)) {
    feederRows();
    plateRow();
    hatRows();
    status();
    return api;
  }

  // the level switch: part of the printer, so first
  if (probeRow) {
    row('Level switch', seg([['in', 'Plugged in'], ['out', 'Unplugged']],
      () => (state.probe ? 'in' : 'out'), (v) => {
        if ((v === 'in') === state.probe || !h.canRestart()) return;
        state.probe = v === 'in';
        save(h.printer, state);
        location.reload();
      }, 'Level switch'),
      'The Z probe. Unplugged, Kiln OS turns probing off (_KILN_PROBE enabled: False, as in local.cfg): '
      + 'probe moves and new meshes are refused, PRINT_START prints on the saved default mesh. Changing it restarts the printer');
  }

  if (ADXL_PRINTERS.includes(h.printer)) adxlRow();
  if (IFS_PRINTERS.includes(h.printer)) ifsRows();

  const kind = () => (!state.reader ? 'off' : state.bridge ? 'bridge' : 'pn532');
  row('Card reader', seg([['off', 'None'], ['pn532', 'PN532 (USB)'], ['bridge', 'LaneTag Bridge']],
    kind, (v) => {
      if (v === kind() || !h.canRestart()) return;
      state.reader = v !== 'off';
      state.bridge = v === 'bridge';
      save(h.printer, state);
      location.reload();
    }, 'Card reader'),
    'An NFC reader for spool tags: a PN532 on a USB-serial adapter, or a LaneTag Bridge (a PN532 and a scale on USB). Changing it restarts the printer');

  if (hasCamera(h.printer)) cameraRow();
  vdsRows();
  if (!state.reader) { status(); return api; }

  row('Plugged in', seg([['in', 'In'], ['out', 'Out']], () => (state.plugged ? 'in' : 'out'), (v) => {
    state.plugged = v === 'in';
    save(h.printer, state);
    h.plug(state.plugged);
    status();
  }, 'Card reader plugged in'), state.bridge
    ? `Its USB port, ${readerPath(state)}: out, the port is gone as when the cable comes out`
    : `Its USB-serial port, ${READER_PATH}: out, the port is gone as when the cable comes out`);

  const pick = document.createElement('select');
  pick.className = 'periph-tag';
  pick.setAttribute('aria-label', 'Tag');
  for (const t of TAGS) pick.add(new Option(t.label, t.id));
  pick.value = state.tag ?? TAGS[0].id;
  const lay = document.createElement('button');
  lay.type = 'button';
  lay.className = 'set-button';
  const mark = () => {
    lay.textContent = state.tag ? 'Take it off' : 'Lay it on the reader';
    lay.classList.toggle('on', !!state.tag);
    pick.disabled = !!state.tag;
    fresh.hidden = !state.written[state.tag ?? pick.value];
  };
  // a tag klippy wrote keeps it; this makes it the new one again
  const fresh = document.createElement('button');
  fresh.type = 'button';
  fresh.className = 'set-button';
  fresh.textContent = 'As new';
  fresh.title = 'What was written on this tag is gone: it holds what a new one does';
  fresh.addEventListener('click', () => {
    delete state.written[state.tag ?? pick.value];
    save(h.printer, state);
    if (state.tag) h.setTag(tagImage(state.tag));
    mark();
  });
  pick.addEventListener('change', () => mark());
  api.tagWritten = (tag) => { if (keepTag(h.printer, state, tag)) mark(); };
  lay.addEventListener('click', () => {
    state.tag = state.tag ? null : pick.value;
    save(h.printer, state);
    h.setTag(tagImage(state.tag, state.written));
    mark();
    status();
  });
  const tagBox = document.createElement('span');
  tagBox.className = 'periph-tagbox';
  tagBox.append(pick, lay, fresh);
  row('Tag', tagBox, 'A spool\'s NFC tag (NTAG215). Laid on, the reader finds it. What the printer writes on it stays on it');
  mark();
  if (state.bridge) scaleRow();
  status();
  return api;

  // The U1's four lanes (T0-T3): the spool in each, put in at the feeder's
  // port, loaded to the head or taken out, run out mid-print; and the tag on
  // it, which the RFID coil by the spool holder reads (FILAMENT_DT_QUERY)
  function feederRows() {
    const sw: HTMLElement[] = [];
    const sendTag = (i: number) => h.setU1Tag(i, u1TagImage(state, i));
    const changed = (i: number) => { save(h.printer, state); sendTag(i); h.u1Spools(u1SpoolColors(state)); status(); };
    for (let i = 0; i < 4; i++) {
      const box = document.createElement('span');
      box.className = 'periph-tagbox';
      const spool = seg([['loaded', 'Loaded'], ['in', 'At port'], ['out', 'None']], () => state.u1Lanes[i], (v) => {
        if (v === state.u1Lanes[i]) return;
        state.u1Lanes[i] = v;
        h.setU1Lane(i, v);
        changed(i);
      }, `Lane ${i + 1} spool`);
      const pick = document.createElement('select');
      pick.setAttribute('aria-label', `Lane ${i + 1} tag`);
      for (const [v, text] of [['', 'No tag'], ...U1_TAGS.map((t) => [t.id, t.label])]) {
        const o = document.createElement('option');
        o.value = v;
        o.textContent = text;
        pick.appendChild(o);
      }
      pick.value = state.u1Tags[i] ?? '';
      const file = document.createElement('input');
      file.type = 'file';
      file.accept = '.bin,.dump,.mfd';
      file.style.display = 'none';
      file.addEventListener('change', async () => {
        const f = file.files?.[0];
        if (!f) return;
        const b = new Uint8Array(await f.arrayBuffer());
        if (b.length !== 1024 && b.length !== 540) { alert('A tag dump is 1024 bytes (MIFARE Classic 1K) or 540 (NTAG215)'); return; }
        state.u1Dumps[i] = btoa(String.fromCharCode(...b));
        state.u1Tags[i] = 'dump';
        changed(i);
      });
      pick.addEventListener('change', () => {
        if (pick.value === 'dump') { file.click(); if (!state.u1Dumps[i]) return; }
        state.u1Tags[i] = pick.value || null;
        changed(i);
      });
      const runOut = document.createElement('button');
      runOut.type = 'button';
      runOut.textContent = 'Run out';
      runOut.title = 'The spool runs out: its tail goes through the feeder and on to the nozzle';
      runOut.addEventListener('click', () => {
        if (state.u1Lanes[i] === 'out') return;
        h.setU1Lane(i, 'end');
        state.u1Lanes[i] = 'out';
        changed(i);
        spool.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === 'out'));
      });
      const at = document.createElement('small');
      sw.push(at);
      box.append(spool, pick, file, runOut, at);
      row(`Lane ${i + 1} (T${i})`, box, i ? '' : 'Each lane\'s spool and the tag on it. Loaded: through the feeder to the head; At port: put in at the feeder, '
        + 'where the feeder pulls it in on its own (FEED_AUTO ... LOAD=1 takes it on to the head); None: taken out. Run out ends the spool mid-print. The RFID reader (two FM175xx '
        + 'chips, a coil per spool) reads the tag: only MIFARE Classic tags signed by Snapmaker. An unsigned or OpenSpool tag shows as no spool, as on the printer');
    }
    api.u1Lanes = (lanes) => lanes.forEach((on, i) => { if (sw[i]) sw[i].textContent = on ? 'at the head' : 'clear of the head'; });
  }

  // The U1's build plate: on the bed, or taken off for the XYZ offset calibration
  function plateRow() {
    row('Build plate', seg([['on', 'On the bed'], ['off', 'Taken off']], () => (state.plate ? 'on' : 'off'), (v) => {
      if ((v === 'on') === state.plate) return;
      state.plate = v === 'on';
      save(h.printer, state);
      h.setU1Plate(state.plate);
      status();
    }, 'Build plate'),
    'The PEI sheet on the heated bed. The coil probe senses the nearest metal: with the plate off it reads the bare bed '
      + '1 mm lower, and the calibration hole near the back left corner (13, 234.5) that Snapmaker\'s XYZ offset calibration '
      + 'probes (XYZ_OFFSET_CALIBRATE: its floor, then its wall in +-Y). Taken off or put back live; '
      + 'the plate\'s thickness and the hole\'s size are guesses');
  }

  // The U1's top cover: on or off, and its two fans as the board runs them
  function hatRows() {
    let fansRow: HTMLElement | null = null;
    const fanText = document.createElement('small');
    const paintFans = () => { if (fansRow) fansRow.style.display = state.hat ? '' : 'none'; };
    row('Top cover', seg([['off', 'None'], ['on', 'Top cover']], () => (state.hat ? 'on' : 'off'), (v) => {
      if ((v === 'on') === state.hat) return;
      state.hat = v === 'on';
      save(h.printer, state);
      h.setU1Hat(state.hat);
      paintFans();
      status();
    }, 'Top cover'),
    'The clear hood over the rim, with its airflow: a recirculation fan through a three-stage filter '
      + '(G3 pre-filter, coconut-shell activated carbon, H12 HEPA) and an exhaust fan out of the back. '
      + 'The main board senses it (PA7); Snapmaker\'s [purifier] runs both fans (SET_PURIFIER, M106 P3). '
      + 'Put on or taken off live');
    const box = document.createElement('span');
    box.className = 'periph-tagbox';
    fanText.textContent = 'Exhaust off, filter fan off';
    box.appendChild(fanText);
    fansRow = row('Cover fans', box, 'As the emulated main board turns them (TIM1 PWM, PE15 power); the filter fan\'s tachometer on PA6');
    paintFans();
    api.u1Fans = (rpm) => {
      const f = (r: number) => (r > 0 ? `${Math.round(r)} rpm` : 'off');
      fanText.textContent = `Exhaust ${f(rpm[0])}, filter fan ${f(rpm[1])}`;
    };
  }

  // The accelerometer board (the V400's: an ADXL345 on USB)
  function adxlRow() {
    const here = row('Accelerometer', seg([['off', 'None'], ['adxl', 'ADXL345 (USB board)']],
      () => (state.adxl ? 'adxl' : 'off'), (v) => {
        if ((v === 'adxl') === state.adxl || !h.canRestart()) return;
        state.adxl = v === 'adxl';
        save(h.printer, state);
        location.reload();
      }, 'Accelerometer'),
      'FLSun\'s accelerometer: an ADXL345 on a USB board of its own (an STM32F103 running Klipper) that clips '
      + 'to the effector. With it set up, Klipper has [adxl345] and [resonance_tester]: '
      + 'ACCELEROMETER_QUERY, TEST_RESONANCES, SHAPER_CALIBRATE. It feels the effector\'s moves. Changing it restarts the printer');
    if (!state.adxl) return;
    // emulated: its cable, and the firmware on it (as Kiln OS found it)
    let found: AdxlState | null = null;
    let line: string | null = null;
    const what = document.createElement('span');
    const button = (label: string, title: string, run: () => void) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'set-button';
      b.textContent = label;
      b.title = title;
      b.addEventListener('click', run);
      return b;
    };
    const back = button('Roll back', 'Kiln\'s own rollback (kiln-flsun-adxl rollback, over SSH on the printer): FLSun\'s firmware '
      + 'from the backup it took, over USB. Klipper restarts', () => { if (h.canRestart()) h.rollbackAdxl(); });
    const renew = button('As shipped', 'Another board, with FLSun\'s firmware as shipped; the printer forgets this one\'s backup. '
      + 'Restarts the printer', () => { if (h.canRestart()) void h.renewAdxl().then(() => location.reload()); });
    const NAMES: Record<string, string> = { stock: 'FLSun\'s', current: 'Kiln OS\'s', old: 'Kiln OS\'s, older' };
    const paint = () => {
      what.textContent = line ?? (!found ? 'not checked yet' : !found.present ? 'no board found' : NAMES[found.state ?? ''] ?? 'unknown');
      what.title = found?.version ?? '';
      back.disabled = line !== null || !found?.present || !['current', 'old'].includes(found.state ?? '');
      renew.disabled = line !== null;
    };
    api.adxl = (s) => { found = s; paint(); };
    api.adxlLog = (l) => { line = l; paint(); };
    void h.adxlEmulated.then((on) => {
      if (!on) return;
      const cable = row('Its USB cable', seg([['in', 'In'], ['out', 'Out']], () => (state.adxlPlugged ? 'in' : 'out'), (v) => {
        state.adxlPlugged = v === 'in';
        save(h.printer, state);
        h.plugAdxl(state.adxlPlugged);
        status();
      }, 'Accelerometer cable'), 'The board\'s cable to the pad. Kiln OS looks for the board when the printer starts; plugged in later, '
        + 'the KILN_ADXL macro\'s Check sets it up');
      const box = document.createElement('span');
      box.className = 'periph-tagbox';
      box.append(what, back, renew);
      const firmware = row('Its firmware', box, 'What the board runs. It comes with FLSun\'s (Klipper v0.10), which Kiln OS\'s Klipper '
        + 'can\'t use: Kiln OS asks at start, and flashes its own over USB (KILN_ADXL). The board keeps it across reloads');
      here.after(cable, firmware);
      paint();
    });
  }

  // The AD5X's IFS: its cable (its port answers, or not), its power, its
  // spools, what is wrong with it
  function ifsRows() {
    row('IFS cable', seg([['in', 'In'], ['out', 'Out']], () => (state.ifsPlugged ? 'in' : 'out'), (v) => {
      state.ifsPlugged = v === 'in';
      save(h.printer, state);
      h.plugIfs(state.ifsPlugged);
      status();
    }, 'IFS cable'), `The Flashforge IFS on its own firmware, run by Kiln OS's ifs.py over ${IFS_PATH} (the printer's ttyS4). `
      + 'Out: nobody answers there');
    const box = document.createElement('span');
    box.className = 'periph-ifs';
    let live: IfsLaneView[] | null = null;
    let head = false;
    const power = document.createElement('button');
    power.type = 'button';
    power.className = 'set-button';
    const lanes = [0, 1, 2, 3].map((c) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'periph-lane';
      b.textContent = String(c + 1);
      b.addEventListener('click', () => {
        const on = !(state.ifsSpools & (1 << c));
        state.ifsSpools ^= 1 << c;
        save(h.printer, state);
        h.setIfsSpool(c + 1, on);
        if (live?.[c]) live[c] = { ...live[c], loaded: on };
        paint();
        status();
      });
      return b;
    });
    const headMark = document.createElement('small');
    headMark.className = 'periph-head';
    const paint = () => {
      power.textContent = `IFS: ${state.ifsPowered ? 'On' : 'Off'}`;
      power.classList.toggle('on', state.ifsPowered);
      power.setAttribute('aria-pressed', String(state.ifsPowered));
      lanes.forEach((b, c) => {
        const l = live?.[c];
        const loaded = !!(state.ifsSpools & (1 << c));
        b.classList.toggle('on', loaded);
        b.classList.toggle('moving', !!l && l.state !== IFS_READY && l.chan === c + 1);
        b.classList.toggle('off', !state.ifsPowered);
        b.setAttribute('aria-pressed', String(loaded));
        b.classList.toggle('ran-out', !loaded && !!l?.ranOut);
        b.title = `Channel ${c + 1}: ` + (loaded ? `spool in${l?.tip ? `, strand ${l.tip} mm out` : ''}: click and it runs out`
          : `${l?.ranOut ? 'ran out, the end of its strand still in the tube' : 'empty'}: click to put a spool in`);
      });
      headMark.textContent = head ? 'filament at the head\'s sensor' : 'head\'s sensor empty';
      headMark.classList.toggle('on', head);
    };
    power.addEventListener('click', () => {
      state.ifsPowered = !state.ifsPowered;
      save(h.printer, state);
      h.setIfsPower(state.ifsPowered);
      paint();
      status();
    });
    const fault = document.createElement('select');
    fault.setAttribute('aria-label', 'IFS fault');
    for (const [v, l] of IFS_FAULTS) fault.add(new Option(l, v));
    fault.value = state.ifsFault;
    fault.addEventListener('change', () => {
      state.ifsFault = fault.value;
      save(h.printer, state);
      h.setIfsFault(state.ifsFault);
      status();
    });
    box.append(power, ...lanes, fault, headMark);
    row('Spools', box, 'Click a channel to put a spool in, or to have it run out: the IFS sees that at once, the head\'s filament sensor when the strand\'s end has passed it. '
      + 'A channel that jams stalls at its next move; an IFS that can\'t home gets stuck at the next channel change');
    api.ifs = (l, hd) => {
      live = l;
      head = hd;
      // an eject takes a spool out: the next start has it out too
      const spools = l.reduce((m, x, c) => (x.loaded ? m | (1 << c) : m), 0);
      if (spools !== state.ifsSpools) {
        state.ifsSpools = spools;
        save(h.printer, state);
        status();
      }
      paint();
    };
    paint();
  }

  // The camera, live
  function cameraRow() {
    const camRow = row('Camera', seg([['off', 'None'], ['usb', 'USB camera']],
      () => (state.camera ? 'usb' : 'off'), (v) => {
        state.camera = v === 'usb';
        save(h.printer, state);
        h.setCamera(state.camera);
        preview();
        status();
      }, 'Camera'), 'A UVC camera in the chamber: Kiln serves it at /webcam/ and adds it to Moonraker\'s webcams (HelixScreen, slicers)');
    const view = document.createElement('img');
    view.className = 'periph-cam';
    view.alt = 'The camera\'s stream, as Moonraker\'s clients get it';
    // the stream itself, through server/'s camera: what HelixScreen gets
    const previewSrc = whileShown(view, () => state.camera);
    const preview = () => {
      view.hidden = !state.camera;
      previewSrc();
    };
    camRow.appendChild(view);
    camRow.hidden = true;
    void h.server.then((on) => {
      camRow.hidden = false;
      if (!on) {
        (camRow.querySelector('.card-seg') as HTMLElement).hidden = true;
        (camRow.querySelector('small') as HTMLElement).textContent = 'Needs server/ (its camera.py serves the stream): it isn\'t running';
        return;
      }
      // the picture comes a moment after the frames start
      setTimeout(preview, 1500);
    });
  }

  // The bridge's scale: what is on its pan (an HX711 load cell, calibrated)
  function scaleRow() {
    const box = document.createElement('span');
    box.className = 'periph-tagbox';
    const range = document.createElement('input');
    range.type = 'range';
    range.min = '0';
    range.max = '1500';
    range.step = '5';
    range.value = String(state.weight);
    range.className = 'periph-weight';
    range.setAttribute('aria-label', 'Weight on the scale (g)');
    const shown = document.createElement('span');
    shown.className = 'periph-grams';
    const set = (g: number) => {
      state.weight = g;
      range.value = String(g);
      shown.textContent = g ? `${g} g` : 'empty';
      save(h.printer, state);
      h.setWeight(g);
      status();
    };
    range.addEventListener('input', () => set(Number(range.value)));
    const preset = (label: string, g: number) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'set-button';
      b.textContent = label;
      b.addEventListener('click', () => set(g));
      return b;
    };
    box.append(range, shown, preset('Empty', 0), preset('Full spool', 1245), preset('Half', 745));
    shown.textContent = state.weight ? `${state.weight} g` : 'empty';
    row('Scale', box, 'The weight on the bridge\'s scale (a 1 kg spool with its 245 g reel when full).');
  }

  // The Flashforge VDS dryer's rows: before the reader's (which stop without one)
  function vdsRows() {
    const socket = h.printer === 'creator5pro';
    row('VDS dryer', seg([['off', 'None'], ['vds', socket ? 'VDS (socket)' : 'VDS (USB RS-485)']],
      () => (state.vds ? 'vds' : 'off'), (v) => {
        if ((v === 'vds') === state.vds || !h.canRestart()) return;
        state.vds = v === 'vds';
        save(h.printer, state);
        location.reload();
      }, 'VDS dryer'),
      (socket ? 'A Flashforge VDS filament dryer in the printer\'s VDS socket (/dev/ttyS3)'
        : 'A Flashforge VDS filament dryer on a USB to RS-485 adapter')
      + '. Adding or removing it restarts the printer');
    if (!state.vds) return;
    row('VDS plugged in', seg([['in', 'In'], ['out', 'Out']], () => (state.vdsPlugged ? 'in' : 'out'), (v) => {
      state.vdsPlugged = v === 'in';
      save(h.printer, state);
      h.plugVds(state.vdsPlugged);
      status();
    }, 'VDS plugged in'), socket ? 'Its cable in the socket, /dev/ttyS3: out, the VDS stops answering'
      : `The adapter's USB port, ${vdsPath(state, h.printer)}: out, the port is gone as when the cable comes out`);
    const boxes = document.createElement('span');
    boxes.className = 'periph-vds';
    const info = document.createElement('small');
    const shown: HTMLElement[] = [];
    for (let i = 0; i < 2; i++) {
      const box = document.createElement('span');
      box.className = 'periph-vds-ch';
      const head = document.createElement('b');
      head.textContent = `Chamber ${'AB'[i]}`;
      const text = document.createElement('span');
      const fault = document.createElement('select');
      fault.setAttribute('aria-label', `Chamber ${'AB'[i]} fault`);
      for (const [v, l] of VDS_FAULTS) fault.add(new Option(v ? `Fault: ${l}` : 'No fault', v));
      fault.value = state.vdsFaults[i];
      fault.addEventListener('change', () => {
        state.vdsFaults[i] = fault.value;
        save(h.printer, state);
        h.setVdsFault(i, fault.value);
      });
      box.append(head, text, fault);
      shown.push(text);
      boxes.appendChild(box);
    }
    boxes.appendChild(info);
    row('Chambers', boxes, 'What the dryer\'s sensors read (the VDS shows the target while within 2 °C of it). A fault breaks that part: the thermistor and the fan end a run');
    const room = document.createElement('input');
    room.type = 'range'; room.min = '10'; room.max = '90'; room.step = '1';
    room.value = String(state.vdsRoom);
    room.className = 'periph-weight';
    room.setAttribute('aria-label', 'Room humidity (%)');
    const roomShown = document.createElement('span');
    roomShown.className = 'periph-grams';
    roomShown.textContent = `${state.vdsRoom} %`;
    room.addEventListener('input', () => {
      state.vdsRoom = Number(room.value);
      roomShown.textContent = `${state.vdsRoom} %`;
      save(h.printer, state);
      h.setVdsRoom(state.vdsRoom);
    });
    const roomBox = document.createElement('span');
    roomBox.className = 'periph-tagbox';
    roomBox.append(room, roomShown);
    row('Room humidity', roomBox, 'Idle chambers creep back to it; humidity mode starts a chamber above its limit (M21 A / B)');
    row('VDS clock', seg([['1', 'Real time'], ['60', '60x']], () => (state.vdsFast ? '60' : '1'), (v) => {
      state.vdsFast = v === '60';
      save(h.printer, state);
      h.setVdsRate(state.vdsFast ? 60 : 1);
    }, 'VDS clock'), 'At 60x an 8 h drying run takes 8 minutes of printer time');
    const state_ = (c: VdsChamberView) => c.fault === 'thermistor' || c.fault === 'fan' ? 'stopped (fault)'
      : c.state === 2 ? (c.paused ? 'paused' : `drying to ${c.target} °C, ${Math.floor(c.remaining / 60)}:${String(c.remaining % 60).padStart(2, '0')} left`)
      : c.state === 1 ? `humidity mode, drying to ${c.target} °C` : 'idle';
    api.vds = (v) => {
      v.chambers.forEach((c, i) => {
        shown[i].textContent = `${c.temp.toFixed(1)} °C (shows ${c.shown}), ${c.rh} % RH, ${state_(c)}`
          + `${c.humidityMode ? ', humidity mode on' : ''}; dried ${c.total} min in all`;
      });
      info.textContent = v.boot ? `In its bootloader (M14 says Boot): waiting for a firmware update` : `Firmware ${v.version}`;
    };
  }
}
