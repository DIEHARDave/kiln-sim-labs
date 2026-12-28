// Somebody's hands on the Creator 5's toolheads: click one in its dock (or
// the Toolheads button) to take it off, wipe its nozzle while it is hot,
// pull the nozzle out, put it back. What the printer notices of it are its
// own switches and sensors (src/emu/world.js hand()).
//
// Copyright (C) 2026  Hunter Laux
// This file may be distributed under the terms of the GNU GPLv3 license.

import * as THREE from 'three';
import type { HandAction, Hands as State } from '../emu/klipperprinters.ts';

const HOT_C = 50; // a nozzle this warm is worth a word
const NOTE_MS = 6000;
const CLICK_PX = 5; // further is a drag: the view turns

export interface HandsOptions {
  view: HTMLCanvasElement;
  camera: THREE.Camera;
  /** the docked toolheads, T0 first */
  tools(): THREE.Object3D[];
  act(what: HandAction, tool: number): void;
}

/** What the panel says about tool i, and what a hand can do with it now */
export function offer(s: State, i: number, onCarriage: number): { text: string; actions: [HandAction, string][] } {
  const c = Math.round(s.temps[i] ?? 25);
  const hot = c >= HOT_C ? `, nozzle ${c} °C` : '';
  if (onCarriage === i) return { text: `T${i} is on the carriage${hot}. The printer puts it back itself.`, actions: [] };
  const out = s.nozzleOut.includes(i);
  const tip = out ? 'Its nozzle is out.' : s.dirty[i] ? 'Plastic sticks to the nozzle.' : 'The nozzle is clean.';
  if (!s.inHand.includes(i)) return { text: `T${i} is in its dock${hot}. ${tip}`, actions: [['take', 'Take it off the dock']] };
  const actions: [HandAction, string][] = [];
  if (!out && s.dirty[i]) actions.push(['wipe', 'Wipe the nozzle']);
  actions.push(out ? ['in', 'Push the nozzle in'] : ['out', 'Pull the nozzle out']);
  actions.push(['back', 'Put it back']);
  return { text: `T${i} is in your hand${hot}. ${tip}`, actions };
}

export class HandsPanel {
  private box = document.createElement('div');
  private open = document.createElement('button');
  private tool = -1;
  private state: State = { inHand: [], nozzleOut: [], dirty: [], temps: [], note: '' };
  private onCarriage = -1;
  private shown = '';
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

  private draw(): void {
    const i = this.tool;
    this.box.hidden = i < 0;
    if (i < 0) return;
    const { text, actions } = offer(this.state, i, this.onCarriage);
    const note = performance.now() - this.asked < NOTE_MS ? this.state.note : '';
    const key = JSON.stringify([i, text, actions, note]);
    if (key === this.shown) return; // (a click needs its button to stay)
    // the temperature alone: only the words change
    const same = this.box.dataset.for === JSON.stringify([i, actions]);
    this.shown = key;
    if (!same) {
      this.box.dataset.for = JSON.stringify([i, actions]);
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
        document.createElement('small'));
    }
    this.box.querySelector('p')!.textContent = text;
    this.box.querySelector('small')!.textContent = note;
  }
}
