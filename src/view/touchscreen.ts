// The touchscreen of a printer's 3D model, live: what HelixScreen draws on
// its canvas in the page (src/helix/) is the picture on the model's screen,
// and taps there go to that canvas. Seen from afar the screen is too small
// to tap: the first tap brings the camera to it, a button takes it back.
//
// Copyright (C) 2026  Hunter Laux
// This file may be distributed under the terms of the GNU GPLv3 license.

import * as THREE from 'three';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

const UPDATE_MS = 33;    // the picture goes to the GPU at most this often
const TAP_WIDTH = 360;   // px on the page: narrower and a tap comes closer first
const FLIGHT_S = 0.5;

/** Where on a w x h screen a hit on its face is: uv runs from the bottom left */
export function screenPoint(uv: { x: number; y: number }, w: number, h: number): [number, number] {
  const at = (v: number, n: number) => Math.max(0, Math.min(n - 1, Math.floor(v * n)));
  return [at(uv.x, w), at(1 - uv.y, h)];
}

/** How far the camera stands for a w x h face to fill `fill` of its view */
export function viewingDistance(w: number, h: number, vfovDeg: number, aspect: number, fill = 0.8): number {
  const t = Math.tan(THREE.MathUtils.degToRad(vfovDeg) / 2);
  return Math.max(h / (2 * t), w / (2 * t * aspect)) / fill;
}

interface Flight { t: number; from: [THREE.Vector3, THREE.Vector3]; to: [THREE.Vector3, THREE.Vector3] }

export class TouchScreen {
  private texture: THREE.CanvasTexture;
  private material: THREE.MeshBasicMaterial;
  private face: THREE.Mesh | null = null;
  private printed: THREE.Material | THREE.Material[] | null = null; // the model's own picture
  private nextUpdate = 0;
  private flight: Flight | null = null;
  private finger: number | null = null; // the pointer on the screen
  private ray = new THREE.Raycaster();
  private back: HTMLButtonElement;

  /** `whole`: the camera back to the whole printer; `moved`: it went to the screen */
  constructor(private screen: HTMLCanvasElement, private view: HTMLCanvasElement,
              private camera: THREE.PerspectiveCamera, private controls: OrbitControls,
              private whole: () => void, private moved: () => void) {
    this.texture = new THREE.CanvasTexture(screen);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 8;
    this.material = new THREE.MeshBasicMaterial({ map: this.texture, toneMapped: false });
    // The page's screen can be folded away or switched to the sim's
    // controls: no size then, and SDL divides by it. Its own pixels stand in
    const rect = screen.getBoundingClientRect.bind(screen);
    screen.getBoundingClientRect = () => {
      const r = rect();
      return r.width && r.height ? r : new DOMRect(0, 0, screen.width, screen.height);
    };
    // (capture: before OrbitControls, which would turn the view)
    view.addEventListener('pointerdown', this.down, true);
    view.addEventListener('pointermove', this.move, true);
    view.addEventListener('pointerup', this.up, true);
    view.addEventListener('pointercancel', this.up, true);
    this.back = document.createElement('button');
    this.back.type = 'button';
    this.back.className = 'view-btn view-back';
    this.back.textContent = 'Show the whole printer';
    this.back.hidden = true;
    this.back.addEventListener('click', () => {
      this.back.hidden = true;
      this.flight = null;
      this.controls.enabled = true;
      this.whole();
    });
    view.parentElement?.append(this.back);
  }

  /** The face of the model on show (a plane, +z out), or none */
  attach(face: THREE.Mesh | null): void {
    if (this.face && this.printed) this.face.material = this.printed;
    this.face = face;
    this.printed = face?.material ?? null;
    if (face) face.material = this.material;
  }

  dispose(): void {
    this.attach(null);
    for (const [type, f] of [['pointerdown', this.down], ['pointermove', this.move],
                             ['pointerup', this.up], ['pointercancel', this.up]] as const)
      this.view.removeEventListener(type, f, true);
    this.view.style.cursor = '';
    if (this.flight) this.controls.enabled = true;
    this.back.remove();
    this.texture.dispose();
    this.material.dispose();
  }

  update(dt: number, now = performance.now()): void {
    if (this.face?.visible && now >= this.nextUpdate) {
      this.texture.needsUpdate = true;
      this.nextUpdate = now + UPDATE_MS;
    }
    const f = this.flight;
    if (!f) return;
    f.t = Math.min(1, f.t + dt / FLIGHT_S);
    const k = f.t * f.t * (3 - 2 * f.t);
    this.camera.position.lerpVectors(f.from[0], f.to[0], k);
    this.controls.target.lerpVectors(f.from[1], f.to[1], k);
    if (f.t === 1) {
      this.flight = null;
      this.controls.enabled = true;
    }
  }

  private hit(e: PointerEvent): THREE.Vector2 | null {
    if (!this.face?.visible) return null;
    const r = this.view.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    const at = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2);
    this.ray.setFromCamera(at, this.camera);
    return this.ray.intersectObject(this.face, false)[0]?.uv ?? null; // (from behind: no hit)
  }

  private size(): [number, number] {
    const p = (this.face!.geometry as THREE.PlaneGeometry).parameters;
    return [p.width, p.height];
  }

  // the face's width on the page, in px
  private widthOnPage(): number {
    const [w] = this.size();
    const [a, b] = [-w / 2, w / 2].map((x) => this.face!.localToWorld(new THREE.Vector3(x, 0, 0)).project(this.camera));
    return Math.hypot((a.x - b.x) * this.view.clientWidth, (a.y - b.y) * this.view.clientHeight) / 2;
  }

  private comeCloser(): void {
    const face = this.face!;
    const target = face.getWorldPosition(new THREE.Vector3());
    const out = face.getWorldDirection(new THREE.Vector3()); // +z
    const d = viewingDistance(...this.size(), this.camera.fov, this.camera.aspect);
    this.flight = {
      t: matchMedia('(prefers-reduced-motion: reduce)').matches ? 1 : 0,
      from: [this.camera.position.clone(), this.controls.target.clone()],
      to: [target.clone().addScaledVector(out, d), target],
    };
    this.controls.enabled = false; // until it's there
    this.back.hidden = false;
    this.moved();
  }

  private down = (e: PointerEvent): void => {
    if (e.button !== 0 || !e.isPrimary) return;
    const uv = this.hit(e);
    if (!uv) return;
    e.stopImmediatePropagation();
    e.preventDefault(); // the focus goes to HelixScreen (its keyboard), not away from it
    if (this.flight) return;
    if (this.widthOnPage() < Math.min(TAP_WIDTH, this.view.clientWidth * 0.6)) return this.comeCloser();
    this.finger = e.pointerId;
    this.view.setPointerCapture(e.pointerId);
    this.screen.focus({ preventScroll: true });
    this.send('mousemove', uv, 0);
    this.send('mousedown', uv, 1);
  };

  private move = (e: PointerEvent): void => {
    if (this.finger === null) {
      if (!e.buttons) this.view.style.cursor = this.hit(e) ? 'pointer' : '';
      return;
    }
    if (e.pointerId !== this.finger) return;
    e.stopImmediatePropagation();
    const uv = this.hit(e);
    if (uv) this.send('mousemove', uv, 1);
  };

  private up = (e: PointerEvent): void => {
    if (e.pointerId !== this.finger) return;
    e.stopImmediatePropagation();
    this.finger = null;
    this.send('mouseup', this.hit(e), 0);
  };

  // a mouse event on HelixScreen's canvas, where SDL listens
  private last: [number, number] = [0, 0];
  private send(type: string, uv: THREE.Vector2 | null, buttons: number): void {
    const s = this.screen;
    if (uv) this.last = screenPoint(uv, s.width, s.height);
    const r = s.getBoundingClientRect();
    s.dispatchEvent(new MouseEvent(type, {
      bubbles: true, cancelable: true, view: window, button: 0, buttons,
      clientX: r.left + ((this.last[0] + 0.5) / s.width) * r.width,
      clientY: r.top + ((this.last[1] + 0.5) / s.height) * r.height,
    }));
  }
}
