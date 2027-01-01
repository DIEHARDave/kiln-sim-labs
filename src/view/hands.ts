// Somebody's hands on the Creator 5's toolheads: click one in its dock (or
// the Toolheads button) to take it off, make its nozzle dirty, wipe it while it is hot,
// pull the nozzle out, put it back; change its filament with the lever on its
// side: cut, pull out, push the new one in. What the printer notices of it are its
// own switches and sensors (src/emu/world.js hand()).
//
// Copyright (C) 2026  Hunter Laux
// This file may be distributed under the terms of the GNU GPLv3 license.

import * as THREE from 'three';
import type { HandAction, Hands as State, Spool } from '../emu/klipperprinters.ts';

const HOT_C = 50; // a nozzle this warm is worth a word
const NOTE_MS = 6000;
const CLICK_PX = 5; // further is a drag: the view turns

/** New spools to put in */
export const NEW_SPOOLS: (Spool & { name: string })[] = [
  { name: 'White PLA', color: 0xf2f2f2, type: 'PLA' }, { name: 'Black PLA', color: 0x181818, type: 'PLA' },
  { name: 'Red PLA', color: 0xc62828, type: 'PLA' }, { name: 'Blue PETG', color: 0x1f5fbf, type: 'PETG' },
  { name: 'Yellow PETG', color: 0xe8c21c, type: 'PETG' }, { name: 'Green ABS', color: 0x2f8f4e, type: 'ABS' },
];

export interface HandsOptions {
  view: HTMLCanvasElement;
  camera: THREE.Camera;
  /** the docked toolheads, T0 first */
  tools(): THREE.Object3D[];
  act(what: HandAction, tool: number, spool?: Spool): void;
}

/** What the panel says about tool i, and what a hand can do with it now */
export function offer(s: State, i: number, onCarriage: number): { text: string; actions: [HandAction, string][] } {
  const c = Math.round(s.temps[i] ?? 25);
  const hot = c >= HOT_C ? `, nozzle ${c} °C` : '';
  const out = s.nozzleOut.includes(i);
  const tip = out ? 'Its nozzle is out.' : s.dirty[i] ? 'Plastic sticks to the nozzle.' : 'The nozzle is clean.';
  // a fault to try the calibration with: plastic as a print leaves it
  const smear: [HandAction, string][] = out || s.dirty[i] ? [] : [['smear', 'Make the nozzle dirty']];
  if (onCarriage === i) return { text: `T${i} is on the carriage${hot}. The printer puts it back itself. ${tip}`, actions: smear };
  if (!s.inHand.includes(i)) return { text: `T${i} is in its dock${hot}. ${tip}`, actions: [['take', 'Take it off the dock'], ...smear] };
  const actions: [HandAction, string][] = [];
  if (!out && s.dirty[i]) actions.push(['wipe', 'Wipe the nozzle']);
  actions.push(...smear);
  actions.push(out ? ['in', 'Push the nozzle in'] : ['out', 'Pull the nozzle out']);
  actions.push(['back', 'Put it back']);
  return { text: `T${i} is in your hand${hot}. ${tip}`, actions };
}

/** ... and about its filament */
export function filamentOffer(s: State, i: number): { text: string; actions: [HandAction, string][] } {
  const f = s.filaments[i];
  const old = Math.round(f.old * 100);
  const rest = old >= 5 && f.spool ? ` The nozzle still holds ${old} % old plastic: purge it.` : '';
  if (!f.strand) return { text: 'No filament. What was below the cutter is still in the nozzle.', actions: [['feed', 'Push it in']] };
  const what = f.spool ? `${f.spool.type} filament` : 'The end of a spool';
  if (f.cut && !old) return { text: `${what}, cut.`, actions: [['pull', 'Pull the filament out']] };
  return { text: `${what}.${rest}`, actions: [['cut', 'Cut the filament'], ['pull', 'Pull the filament out']] };
}

export class HandsPanel {
  private box = document.createElement('div');
  private open = document.createElement('button');
  private tool = -1;
  private state: State = { inHand: [], nozzleOut: [], dirty: [], temps: [], note: '', filaments: [] };
  private onCarriage = -1;
  private shown = '';
  private spool = 0; // of NEW_SPOOLS, picked for the next change
  private asked = -Infinity; // when something was tried on this tool: its note shows for a while
  private pressed: [number, number] | null = null;
  private ray = new THREE.Raycaster();

  constructor(private o: HandsOptions) {
    this.box.className = 'hands';
    this.box.hidden = true;
    this.box.setAttribute('role', 'group');
    this.box.setAttribute('aria-label', 'Toolhead');
    this.open.type = 'button';
    this.open.className = 'view-btn view-tools';
    this.open.textContent = 'Toolheads';
    this.open.title = 'Take a toolhead in your hand. Or click one in the picture';
    this.open.addEventListener('click', () => this.pick(this.tool < 0 ? 0 : -1));
    o.view.parentElement?.append(this.open, this.box);
    o.view.addEventListener('pointerdown', (e) => { this.pressed = e.button ? null : [e.clientX, e.clientY]; });
    o.view.addEventListener('pointerup', (e) => {
      const p = this.pressed;
      this.pressed = null;
      if (!p || Math.hypot(e.clientX - p[0], e.clientY - p[1]) > CLICK_PX) return;
      const i = this.hit(e);
      if (i >= 0) this.pick(i);
    });
  }

  /** The printer's state, as it comes (20 a second) */
  update(state: State, onCarriage: number): void {
    this.state = state;
    this.onCarriage = onCarriage;
    this.draw();
  }

  private hit(e: PointerEvent): number {
    const r = this.o.view.getBoundingClientRect();
    if (!r.width || !r.height) return -1;
    this.ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2), this.o.camera);
    let best = -1, near = Infinity;
    this.o.tools().forEach((t, i) => {
      if (!t.visible) return;
      const h = this.ray.intersectObject(t, true)[0];
      if (h && h.distance < near) { near = h.distance; best = i; }
    });
    return best;
  }

  private pick(i: number): void {
    this.tool = i;
    this.asked = -Infinity;
    this.shown = '';
    this.draw();
  }

  private pickSpool(): HTMLSelectElement {
    const s = document.createElement('select');
    s.setAttribute('aria-label', 'New filament');
    NEW_SPOOLS.forEach((n, k) => s.add(new Option(n.name, String(k), k === this.spool, k === this.spool)));
    s.addEventListener('change', () => { this.spool = +s.value; });
    return s;
  }

  private draw(): void {
    const i = this.tool;
    this.box.hidden = i < 0;
    if (i < 0 || !this.state.filaments[i]) return;
    const { text, actions } = offer(this.state, i, this.onCarriage);
    const fil = filamentOffer(this.state, i);
    const note = performance.now() - this.asked < NOTE_MS ? this.state.note : '';
    const key = JSON.stringify([i, text, fil, actions, note]);
    if (key === this.shown) return; // (a click needs its button to stay)
    // the temperature alone: only the words change
    const same = this.box.dataset.for === JSON.stringify([i, actions, fil.actions]);
    this.shown = key;
    if (!same) {
      this.box.dataset.for = JSON.stringify([i, actions, fil.actions]);
      const button = (label: string, act: () => void, on = false) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'set-button';
        b.textContent = label;
        b.classList.toggle('on', on);
        b.addEventListener('click', act);
        return b;
      };
      const row = (...b: HTMLElement[]) => { const d = document.createElement('div'); d.append(...b); return d; };
      this.box.replaceChildren(
        row(...this.o.tools().map((_, n) => button(`T${n}`, () => this.pick(n), n === i)), button('Close', () => this.pick(-1))),
        document.createElement('p'),
        row(...actions.map(([what, label]) => button(label, () => { this.asked = performance.now(); this.o.act(what, i); }))),
        document.createElement('p'),
        row(...(fil.actions[0][0] === 'feed' ? [this.pickSpool()] : []),
            ...fil.actions.map(([what, label]) => button(label, () => {
              this.asked = performance.now();
              this.o.act(what, i, what === 'feed' ? { color: NEW_SPOOLS[this.spool].color, type: NEW_SPOOLS[this.spool].type } : undefined);
            }))),
        document.createElement('small'));
    }
    const [p, q] = this.box.querySelectorAll('p');
    p.textContent = text;
    q.textContent = fil.text;
    this.box.querySelector('small')!.textContent = note;
  }
}
