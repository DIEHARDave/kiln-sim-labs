// The printers klipper.worker.ts can run: each one's boards (Klipper's own
// MCU code in WebAssembly), its klippy and config, and the world around
// them. Only the chosen printer's files are fetched.
//
// Copyright (C) 2026  Hunter Laux
// This file may be distributed under the terms of the GNU GPLv3 license.

import type { WasmBoard } from './wasmboard.js';
import type { KlipperPrinter } from './device.ts';
import c5Zip from '../kiln/klippy.zip?url';
import c5MainWasm from '../mcu/wasm/main.wasm?url';
import c5FocWasm from '../mcu/wasm/main-foc.wasm?url';
import c5EboardWasm from '../mcu/wasm/eboard.wasm?url';
import c5HeaterWasm from '../mcu/wasm/heater.wasm?url';
import c5LevelWasm from '../mcu/wasm/level.wasm?url';
import adZip from '../kiln/klippy-ad5x.zip?url';
import adMainWasm from '../mcu/wasm/ad5x-main.wasm?url';
import adEboardWasm from '../mcu/wasm/ad5x-eboard.wasm?url';
import adIfsWasm from '../mcu/wasm/ad5x-ifs.wasm?url';

export interface BoardFiles {
  name: string;
  /** klippy's device for it (the config's serial:) */
  path: string;
  load: () => Promise<{ default: unknown }>;
  dict: () => Promise<{ default: string }>;
  wasm: string;
}

/** The filament's way, for the 3D view (the AD5X) */
export interface Filaments {
  tips: (number | null)[];
  used: number[];
  tubes: number[];
}

/** What the worker asks of a printer's world */
export interface World {
  update(): void;
  position(): number[];
  takePath(): number[][];
  recentMotion(seconds: number): number[][];
  log: string[];
  /** the motors' angles, rad */
  angles(): number[];
  /** the toolhead board's events, where the page counts the extruder's steps */
  events(): number[][];
  tool(): number;
  filaments?(): Filaments;
  /** the build plate on or off the bed (the Creator 5's bowl is under it) */
  setPlate?(on: boolean): void;
  /** somebody's hands on a toolhead (the Creator 5's docks: world.js hand()) */
  hand?(what: HandAction, tool: number, spool?: Spool): void;
  hands?(): Hands;
}
/** What a hand does with a toolhead */
export type HandAction = 'take' | 'back' | 'wipe' | 'out' | 'in' | 'cut' | 'pull' | 'feed';
export interface Spool { color: number; type: string }
export interface Hands {
  inHand: number[]; nozzleOut: number[]; dirty: number[]; temps: number[]; note: string;
  /** each toolhead's filament (c5filament.js state()) */
  filaments: { strand: boolean; cut: boolean; spool: Spool | null; melt: number; type: string; old: number }[];
}

export interface KlipperPrinterSetup {
  zip: string;
  boards: (motors: 'demo' | 'foc') => BoardFiles[];
  world: (boards: WasmBoard[], plantModel: boolean) => Promise<{ world: World; devices?: { path: string; answer(line: string): string }[] }>;
}

const creator5pro: KlipperPrinterSetup = {
  zip: c5Zip,
  // the main board: demo (Kiln's glue on ideal motors, the default) or foc
  // (SimpleFOC, stage C, the motor plant: mcu/build.sh)
  boards: (motors) => [
    motors === 'foc'
      ? { name: 'main', path: '/dev/ttyS2', load: () => import('../mcu/wasm/main-foc.mjs'), wasm: c5FocWasm, dict: () => import('../mcu/wasm/main.dict?raw') }
      : { name: 'main', path: '/dev/ttyS2', load: () => import('../mcu/wasm/main.mjs'), wasm: c5MainWasm, dict: () => import('../mcu/wasm/main.dict?raw') },
    { name: 'eboard', path: '/dev/ttyS5', load: () => import('../mcu/wasm/eboard.mjs'), wasm: c5EboardWasm, dict: () => import('../mcu/wasm/eboard.dict?raw') },
    { name: 'heater', path: '/dev/ttyS4', load: () => import('../mcu/wasm/heater.mjs'), wasm: c5HeaterWasm, dict: () => import('../mcu/wasm/heater.dict?raw') },
    { name: 'level', path: '/dev/ttyS7', load: () => import('../mcu/wasm/level.mjs'), wasm: c5LevelWasm, dict: () => import('../mcu/wasm/level.dict?raw') },
  ],
  async world([main, eboard, heater, level], plantModel) {
    const [{ C5World }, { C5Thermal }] = await Promise.all([import('./world.js'), import('./thermal.js')]);
    main.setPlantModel(plantModel);
    const w = new C5World({ main, eboard, heater, level, thermal: new C5Thermal({ heater, main }), probe: true, forward: true, path: true, wear: true });
    return {
      world: {
        update: () => w.update(), position: () => w.position(), takePath: () => w.takePath(),
        recentMotion: (s) => w.recentMotion(s), log: w.log,
        angles: () => main.motorAngles(), events: () => w.takeEboardEvents(), tool: () => w.heldTool(),
        setPlate: (on) => w.setPlate(on),
        hand: (what, tool, spool) => { w.hand(what, tool, spool); }, hands: () => w.hands(),
      },
    };
  },
};

const ad5x: KlipperPrinterSetup = {
  zip: adZip,
  boards: () => [
    { name: 'ad5x-main', path: '/dev/ttyS2', load: () => import('../mcu/wasm/ad5x-main.mjs'), wasm: adMainWasm, dict: () => import('../mcu/wasm/ad5x-main.dict?raw') },
    { name: 'ad5x-eboard', path: '/dev/ttyS5', load: () => import('../mcu/wasm/ad5x-eboard.mjs'), wasm: adEboardWasm, dict: () => import('../mcu/wasm/ad5x-eboard.dict?raw') },
    { name: 'ad5x-ifs', path: '/dev/ttyS4', load: () => import('../mcu/wasm/ad5x-ifs.mjs'), wasm: adIfsWasm, dict: () => import('../mcu/wasm/ad5x-ifs.dict?raw') },
  ],
  async world([main, eboard, ifs]) {
    const { AD5XWorld } = await import('./ad5xklipper.js');
    const w = new AD5XWorld({ main, eboard, ifs, path: true });
    return {
      world: {
        update: () => w.update(), position: () => w.position(), takePath: () => w.takePath(),
        recentMotion: (s) => w.recentMotion(s), log: w.log,
        angles: () => w.angles(), events: () => [], tool: () => 0, filaments: () => w.filament.state(),
      },
      devices: [{ path: '/dev/ttyS7', answer: (l) => w.weigh(l) }],
    };
  },
};

export const KLIPPER_PRINTERS: Record<KlipperPrinter, KlipperPrinterSetup> = { creator5pro, ad5x };
