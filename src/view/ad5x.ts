// The Flashforge AD5X: its open steel frame, and the printed enclosure
// around it (Flashforge's "basic" one), which can be taken off.
//
// Sizes: the frame's from Flashforge's published frame model, the
// enclosure's from the sizes of its printed parts, the rest measured in
// photos (about +/- 3 mm in width and height, more in depth). The shapes
// here are our own. The badge, the pillars' holes, the
// perforated grilles and the touchscreen's page are DIEHARDave's, from his
// model of it.
//
// Printer X to the right, Y to the back, h up from the table; three's
// x, -z and y (scene.ts). The plate's top is at h 300 with Z 0.
//
// Copyright (C) 2026  Hunter Laux
// This file may be distributed under the terms of the GNU GPLv3 license.

import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { PrinterProfile } from '../sim/profiles';
import { Belt, type Wrap } from './belt';
import { Batch, glass, makeFan, mat } from './creator5';

const NOZZLE = 300;
// the frame's outline and heights
const F = { x0: -67, x1: 297, y0: -40, y1: 328, base: 43, top: 410, ring: 35, leg: 42 };
const CX = (F.x0 + F.x1) / 2, CY = (F.y0 + F.y1) / 2;
// the enclosure: three pillar pieces to a side, the lid's ring over them
const E = { joints: [43, 225, 412, 562], top: 604, out: 5, corner: 26 };
const ROD = { hi: 81, lo: 27, r: 4, y: 37 }; // the X rods, from the nozzle
const BELT_H = [368, 345];
// the corner pulleys (20 teeth, radius to the belt's middle); the beam's
// idlers (rb) stand just clear of the head, which fixes the corners' X
const BELT = { xl: -45, xr: 275, front: -10, back: 296, r: 40 / (2 * Math.PI), rb: 6.3, y: 33 };
const Y_ROD = [-30, 260];
const SCREWS = [[-43, 32], [270, 32], [113, 260]]; // the three Z screws
const SHAFTS = [[-43, 4], [270, 4], [89, 260], [137, 260]];
const IFS = { x0: 302, x1: 355, y0: 78, y1: 210, h0: 398, h1: 479, pitch: 16.5, y: 152, x: 330 };
const HOLDERS = [[-9, 332], [-9, 122], [298, 332], [298, 122]]; // slots 1-4: Y, h
const SPOOL = { r: 100, hub: 40, w: 66, x: 312 };
const WINDOW = { y: 120, h: 512 }; // the tubes' opening in the right panel
const HEAD_TOP = 104;
const CONE = [-14, -2, 118]; // the 4-to-1 on the head: x, y, h from the nozzle

const COLOR = {
  steel: 0x4a4e54, plastic: 0x3b3e43, head: 0x8f939a, gray: 0x767d81, tray: 0x8a8c8e, pei: 0x9c7e54,
  black: 0x212327, screen: 0x26282c, rod: 0xe2e5e8, tube: 0xeef3f3, print: 0x403e4b, brass: 0xb5892f,
  motor: 0x1d1f23, sticker: 0x026ebd, warn: 0xf2d21b,
};
/** The four spools' filament */
export const AD5X_SPOOLS = [0xe8743b, 0x4f86c6, 0x63a46c, 0xd9d9d6];

export interface Filaments {
  /** each strand's tip, mm from the IFS's gear; null: no spool */
  tips: (number | null)[];
  /** mm each slot's spool has given */
  used: number[];
  /** the tubes' lengths, gear to toolhead sensor */
  tubes: number[];
}

type V = [number, number, number]; // printer X, Y, h
/** The spools' axles, slots 1-4: front top, front bottom, back top, back bottom */
export const SPOOLS = HOLDERS.map(([Y, H]) => ({ Y, H }));
const at = ([x, y, h]: V) => new THREE.Vector3(x, h, -y);

function roundRect<T extends THREE.Path>(p: T, x0: number, x1: number, y0: number, y1: number, r: number): T {
  p.moveTo(x0 + r, y0);
  p.lineTo(x1 - r, y0);
  p.absarc(x1 - r, y0 + r, r, -Math.PI / 2, 0, false);
  p.lineTo(x1, y1 - r);
  p.absarc(x1 - r, y1 - r, r, 0, Math.PI / 2, false);
  p.lineTo(x0 + r, y1);
  p.absarc(x0 + r, y1 - r, r, Math.PI / 2, Math.PI, false);
  p.lineTo(x0, y0 + r);
  p.absarc(x0 + r, y0 + r, r, Math.PI, Math.PI * 1.5, false);
  return p;
}
const extrude = (s: THREE.Shape, depth: number, curveSegments = 10) => new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: false, curveSegments });
/** A shape in X, Y standing from h0 to h1 */
const standing = (s: THREE.Shape, h0: number, h1: number) => extrude(s, h1 - h0).rotateX(-Math.PI / 2).translate(0, h0, 0);
/** A shape in X, h; its front at Y y0, `d` deep */
const facing = (s: THREE.Shape, y0: number, d: number) => extrude(s, d).translate(0, 0, -y0 - d);
/** A shape in Y, h (y to the back), from X x0, `d` thick */
const sideways = (s: THREE.Shape, x0: number, d: number, seg = 10) => extrude(s, d, seg).rotateY(Math.PI / 2).translate(x0, 0, 0);

/** An L-shaped corner leg, its outer edge rounded; sx, sy: which corner */
function leg(cx: number, cy: number, sx: number, sy: number, w: number, d: number, t: number, r: number): THREE.Shape {
  const s = new THREE.Shape();
  const p = (x: number, y: number): [number, number] => [cx - sx * x, cy - sy * y];
  s.moveTo(...p(r, 0));
  s.lineTo(...p(w, 0));
  s.lineTo(...p(w, t));
  s.lineTo(...p(Math.max(r, t), t));
  s.quadraticCurveTo(...p(t, t), ...p(t, Math.max(r, t)));
  s.lineTo(...p(t, d));
  s.lineTo(...p(0, d));
  s.lineTo(...p(0, r));
  s.quadraticCurveTo(...p(0, 0), ...p(r, 0));
  return s;
}

// A canvas texture, drawn once (none where there's no DOM, as in the tests)
function canvasTexture(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void): THREE.Texture | null {
  if (typeof document === 'undefined') return null;
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const ctx = cv.getContext('2d');
  if (!ctx) return null;
  draw(ctx);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

const text = (s: string, w: number, h: number, font: string, color: string, mark = false) =>
  canvasTexture(w, h, (c) => {
    c.fillStyle = color;
    c.font = font;
    c.textBaseline = 'middle';
    let x = 0;
    if (mark) {
      // Flashforge's mark: a slanted diamond with a notch
      const s2 = h * 0.38;
      c.beginPath();
      c.moveTo(s2, h / 2 - s2); c.lineTo(2 * s2, h / 2); c.lineTo(s2, h / 2 + s2); c.lineTo(0, h / 2);
      c.closePath();
      c.fill();
      c.fillStyle = '#18191c';
      c.fillRect(s2 * 0.75, h / 2 - s2 * 0.5, s2 * 0.5, s2);
      c.fillStyle = color;
      x = 2.5 * s2;
    }
    c.fillText(s, x, h / 2 + 2);
  });

// rows of holes down a post's face (transparent between them)
const holesTexture = () => canvasTexture(32, 512, (c) => {
  c.fillStyle = '#060607';
  for (let y = 18; y < 512; y += 26) {
    c.beginPath();
    c.arc(16, y, 4.5, 0, Math.PI * 2);
    c.fill();
  }
});

// a perforated grille: rows of round holes in a black frame
const perfTexture = () => canvasTexture(128, 256, (c) => {
  c.fillStyle = '#16171a';
  c.fillRect(0, 0, 128, 256);
  c.fillStyle = '#050506';
  for (let y = 10; y < 250; y += 9) for (let x = 10 + ((y / 9) % 2) * 4; x < 120; x += 9) {
    c.beginPath();
    c.arc(x, y, 3, 0, Math.PI * 2);
    c.fill();
  }
});

// the touchscreen's home page: icons down the left, the printer in the
// middle, the two temperatures on the right
const screenTexture = () => canvasTexture(400, 240, (c) => {
  c.fillStyle = '#0d0f12';
  c.fillRect(0, 0, 400, 240);
  c.fillStyle = '#171a1f';
  c.fillRect(0, 0, 52, 240);
  c.fillStyle = '#3d8bfd';
  c.beginPath(); c.arc(26, 30, 9, 0, Math.PI * 2); c.fill();
  c.fillStyle = '#8a93a3';
  for (const y of [72, 112, 152, 192]) { c.beginPath(); c.arc(26, y, 8, 0, Math.PI * 2); c.fill(); }
  c.fillStyle = '#aab2bf';
  c.font = '14px sans-serif';
  c.fillText('AD5X', 64, 20);
  // the printer
  c.strokeStyle = '#c9ced6';
  c.lineWidth = 4;
  c.strokeRect(150, 60, 90, 100);
  c.fillStyle = '#c9ced6';
  c.fillRect(185, 72, 20, 26);
  c.fillStyle = '#b59c55';
  c.fillRect(160, 140, 70, 6);
  c.fillStyle = '#aab2bf';
  c.font = '13px sans-serif';
  c.fillText('AD5X', 180, 185);
  c.font = '16px sans-serif';
  for (const [y, t] of [[78, '25°C'], [140, '25°C']] as const) {
    c.fillStyle = '#171a1f';
    c.fillRect(300, y - 22, 84, 40);
    c.fillStyle = '#e5e9f0';
    c.fillText(t, 320, y + 4);
  }
});

function label(text: string, w: number, h: number, color = '#d7d4d7', size = 0.8, font = '700'): THREE.Mesh {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = Math.round((512 * h) / w);
  const g = c.getContext('2d')!;
  g.fillStyle = color;
  g.font = `${font} ${c.height * size}px "Noto Sans", sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, 256, c.height * 0.54);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshStandardMaterial({ map: t, transparent: true, roughness: 0.7, polygonOffset: true, polygonOffsetFactor: -1 }));
}

/** A tube along a curve whose end moves: rebuilt when it does */
class Hose {
  mesh: THREE.Mesh;
  constructor(private r: number, m: THREE.Material, private segments = 28) {
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), m);
    this.mesh.frustumCulled = false;
  }

  set(curve: THREE.Curve<THREE.Vector3>, from = 0, to = 1): void {
    this.mesh.geometry.dispose();
    this.mesh.visible = to - from > 0.002;
    if (!this.mesh.visible) return;
    const n = Math.max(2, Math.ceil(this.segments * (to - from)));
    const part = from <= 0 && to >= 1 ? curve
      : new THREE.CatmullRomCurve3(Array.from({ length: n + 1 }, (_, i) => curve.getPointAt(from + ((to - from) * i) / n)));
    this.mesh.geometry = new THREE.TubeGeometry(part, n, this.r, 7);
  }
}

export class AD5XModel {
  root = new THREE.Group();
  bed = new THREE.Group();
  beam = new THREE.Group();
  head = new THREE.Group();
  /** the printed covers, panels, door and lid */
  enclosure = new THREE.Group();
  bedHeat: THREE.MeshStandardMaterial;
  nozzleTip: THREE.MeshStandardMaterial;
  fanBlades!: THREE.Group;
  nozzleY = NOZZLE;
  partY = 0;
  /** each slot's filament, for the lines it lays (scene.ts) */
  toolColors = [...AD5X_SPOOLS];

  private m = {
    steel: mat(COLOR.steel, { roughness: 0.6, metalness: 0.15, side: THREE.DoubleSide }),
    plastic: mat(COLOR.plastic, { roughness: 0.5, metalness: 0.05 }),
    head: mat(COLOR.head, { roughness: 0.55, metalness: 0.05 }),
    gray: mat(COLOR.gray, { roughness: 0.6, metalness: 0.05 }),
    tray: mat(COLOR.tray, { roughness: 0.6, metalness: 0.05 }),
    black: mat(COLOR.black, { roughness: 0.7, metalness: 0.05 }),
    rod: mat(COLOR.rod, { roughness: 0.25, metalness: 0.55 }),
    motor: mat(COLOR.motor, { roughness: 0.5, metalness: 0.4 }),
    print: mat(COLOR.print, { roughness: 0.75, metalness: 0.02 }),
    tube: new THREE.MeshStandardMaterial({ color: COLOR.tube, transparent: true, opacity: 0.3, roughness: 0.3, depthWrite: false }),
    warn: mat(COLOR.warn, { roughness: 0.6 }),
  };
  // the spools' windings: a line every 1.75 mm
  private windings = AD5X_SPOOLS.map((c) => {
    const cv = document.createElement('canvas');
    cv.width = 4;
    cv.height = 16;
    const g = cv.getContext('2d')!;
    for (let i = 0; i < 16; i++) {
      const v = Math.round(255 * (0.62 + 0.38 * Math.sin((Math.PI * (i + 0.5)) / 16)));
      g.fillStyle = `rgb(${v},${v},${v})`;
      g.fillRect(0, i, 4, 1);
    }
    const map = new THREE.CanvasTexture(cv);
    map.wrapS = map.wrapT = THREE.RepeatWrapping;
    map.repeat.set(1, 33);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 8;
    return mat(c, { map, roughness: 0.5, metalness: 0.02 });
  });
  private strandM = AD5X_SPOOLS.map((c) => mat(c, { roughness: 0.45, metalness: 0.02 }));
  private pulleys: THREE.Group[] = [];
  private screws: THREE.Group[] = [];
  private spools: THREE.Group[] = [];
  private belts: Belt[] = [];
  private beltAt = new THREE.Vector2(NaN, NaN);
  private tubes: Hose[] = [];
  private strands: Hose[] = [];
  private clip = new THREE.Mesh(new THREE.CylinderGeometry(10, 10, 11, 20, 1, true), mat(COLOR.black, { side: THREE.DoubleSide }));
  private cable = new Hose(3.2, this.m.black, 30);
  private hoseAt = new THREE.Vector2(NaN, NaN);
  private tipsAt: (number | null)[] = [];
  private curves: THREE.Curve<THREE.Vector3>[] = [];
  private closed = true;
  screenFace: THREE.Mesh | null = null;
  private lanes: boolean[] | null = null;

  constructor(_profile: PrinterProfile) {
    this.bedHeat = mat(COLOR.pei, { roughness: 0.75, metalness: 0.15, emissive: new THREE.Color(0xff3300), emissiveIntensity: 0 });
    this.nozzleTip = mat(COLOR.brass, { metalness: 0.9, roughness: 0.25, emissive: new THREE.Color(0xff4500), emissiveIntensity: 0 });
    this.frame();
    this.rearBay();
    this.screen();
    this.zAxis();
    this.buildBed();
    this.gantry();
    this.buildHead();
    this.ifs();
    this.buildEnclosure();
    const lamp = new THREE.PointLight(0xffffff, 1.4, 700, 0.6);
    lamp.position.set(CX, F.top - 30, -F.y0 - 60);
    this.root.add(lamp);
    // and a soft one behind it: the back is black on black otherwise
    const rear = new THREE.PointLight(0xdfe6f0, 0.9, 0, 0);
    rear.position.set(CX - 300, 700, -F.y1 - 900);
    this.root.add(rear);
    this.root.add(this.bed, this.beam, this.head, this.enclosure);
  }

  /** With its panels, door and lid, or the bare frame */
  setEnclosed(on: boolean): void {
    this.closed = on;
    this.enclosure.visible = on;
    this.hoseAt.set(NaN, NaN);
  }
  get enclosed(): boolean { return this.closed; }

  // A flat picture on a face: `at` is its middle (three's x, h, z)
  private decal(tex: THREE.Texture | null, w: number, h: number, x: number, y: number, z: number, turn = 0, transparent = true): THREE.Mesh | null {
    if (!tex) return null;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshStandardMaterial({ map: tex, transparent, roughness: 0.6, metalness: 0.1, depthWrite: !transparent }));
    m.position.set(x, y, z);
    m.rotation.y = turn;
    this.root.add(m);
    return m;
  }

  private frame(): void {
    const b = new Batch(), { steel, plastic, black, rod } = this.m;
    // the base tray on four feet
    b.add(standing(roundRect(new THREE.Shape(), F.x0 - 0.5, F.x1 + 0.5, F.y0 - 0.5, F.y1 + 0.5, 22), 5, F.base), plastic);
    for (const x of [F.x0 + 24, F.x1 - 24]) for (const y of [F.y0 + 24, F.y1 - 34]) b.cyl(black, 12, x, y, 0, 6, 20);
    // four bent-steel pillars
    const corners: [number, number, number, number][] = [[F.x0, F.y0, -1, -1], [F.x1, F.y0, 1, -1], [F.x0, F.y1, -1, 1], [F.x1, F.y1, 1, 1]];
    for (const [cx, cy, sx, sy] of corners) {
      b.add(standing(leg(cx + -sx * 2, cy + -sy * 2, sx, sy, F.leg - 4, F.leg, 2, 17), F.base, F.top - 2), steel);
      // pan screws at the top of each, front or back and side
      for (const h of [382, 402]) {
        const g = new THREE.CylinderGeometry(3.9, 3.9, 2, 12);
        b.place(g.clone().rotateX(Math.PI / 2), black, cx - sx * 26, h, -(cy - sy * 1));
        b.place(g.rotateZ(Math.PI / 2), black, cx - sx * 1, h, -(cy - sy * 26));
      }
    }
    // the top ring: a flat frame with a rim down its outside
    const flat = roundRect(new THREE.Shape(), F.x0 + 2, F.x1 - 2, F.y0 + 2, F.y1 - 2, 18);
    flat.holes.push(roundRect(new THREE.Path(), F.x0 + 47, F.x1 - 47, F.y0 + 40, F.y1 - 70, 6));
    b.add(standing(flat, F.top - 2, F.top), steel);
    const rim = roundRect(new THREE.Shape(), F.x0 + 1, F.x1 - 1, F.y0 + 1, F.y1 - 1, 18);
    rim.holes.push(roundRect(new THREE.Path(), F.x0 + 3, F.x1 - 3, F.y0 + 3, F.y1 - 3, 16));
    b.add(standing(rim, F.top - F.ring, F.top - 1), steel);
    // the flat beams at the middle of both sides
    for (const x of [F.x0 + 2, F.x1 - 4]) b.box(steel, x, x + 2, F.y0 + 30, F.y1 - 30, 282, 310);
    b.box(steel, F.x0 + 2, F.x0 + 36, F.y0 + 30, F.y1 - 60, 308, 310);
    b.box(steel, F.x1 - 36, F.x1 - 2, F.y0 + 30, F.y1 - 60, 308, 310);
    // the base's inside floor
    b.box(steel, F.x0 + 8, F.x1 - 8, F.y0 + 8, F.y1 - 8, F.base, F.base + 1.5);
    // the block the cutter's lever is pressed against, front left
    b.box(black, F.x0 + 22, F.x0 + 47, F.y0 + 6, F.y0 + 36, 352, 380);
    b.box(rod, F.x0 + 45, F.x0 + 49, F.y0 + 14, F.y0 + 28, 356, 378);
    b.into(this.root);
    const name = label('AD5X', 46, 14);
    name.position.set(23, 397, -F.y0 + 0.2);
    this.root.add(name);
    this.decal(text('FLASHFORGE', 720, 96, 'bold 78px "Noto Sans", "Arial Black", sans-serif', '#bfc1c6', true), 150, 20, 118, 25, -F.y0 + 1);
    const holes = holesTexture();
    for (const x of [F.x0 + 30, F.x1 - 30]) this.decal(holes, 9, 320, x, 212, -F.y0 - 1.8);
    for (const y of [F.y0 + 30, F.y1 - 30]) this.decal(holes, 9, 320, F.x0 + 1.8, 212, -y, -Math.PI / 2);
  }

  private rearBay(): void {
    const b = new Batch(), { plastic, black, gray } = this.m;
    const y = 268, back = F.y1 - 6;
    b.box(plastic, F.x0 + 27, 75, y, back, F.base, 296); // left of the Z screw
    b.box(plastic, 151, F.x1 - 38, y, back, F.base, 296);
    b.box(plastic, 75, 151, back - 8, back, F.base, 296);
    for (const [h0, h1] of [[66, 154], [190, 288]]) {
      this.decal(perfTexture(), 49, h1 - h0, 232.5, (h0 + h1) / 2, -y + 0.6, 0, false);
      b.box(black, 184, 206, y - 6, y, (h0 + h1) / 2 - 12, (h0 + h1) / 2 + 4); // its latch
    }
    this.back(b, back);
    // the purge box on it, its flap, and the chute's outlet behind
    const box = roundRect(new THREE.Shape(), 29, 66, 249, 300, 3);
    box.holes.push(roundRect(new THREE.Path(), 34, 61, 278, 296, 2));
    b.add(facing(box, 236, 2), plastic);
    b.box(plastic, 29, 31, 238, y, 249, 300);
    b.box(plastic, 64, 66, 238, y, 249, 300);
    b.box(plastic, 31, 64, 238, y, 249, 252);
    b.cylX(gray, 1.6, 28, 67, 242, 298);
    b.box(black, 32, 63, 242, 262, 296.5, 298);
    // the brush: a comb of short stiff teeth
    b.box(black, 65, 84, 228, 240, 286, 293);
    for (let x = 66.5; x < 83; x += 2.6) b.box(black, x, x + 1.4, 228.5, 234, 293, 299.4);
    b.into(this.root);
  }

  // The rear cover from outside, after a photo of one: X runs right to left
  private back(b: Batch, y: number): void {
    const { steel, black, rod, plastic } = this.m;
    // the cover, the waste outlet cut through it, a sloping chute behind
    const cover = roundRect(new THREE.Shape(), -35, 270, 30, 377, 3);
    cover.holes.push(roundRect(new THREE.Path(), 34, 69, 168, 280, 1));
    b.add(facing(cover, y, 2), steel);
    b.place(new THREE.BoxGeometry(35, 126, 1.5), black, 51.5, 224, -(y - 20), -0.42);
    b.box(black, 33, 34, y - 46, y, 168, 280);
    b.box(black, 69, 70, y - 46, y, 168, 280);
    b.box(steel, -20, 195, y + 2, y + 3, 335, 347); // the raised rib
    // the belts' tension screws, two to a slot
    for (const [x0, x1, h] of [[208, 249, 341], [-20, 21, 321]]) {
      b.add(facing(roundRect(new THREE.Shape(), x0, x1, h - 6.5, h + 6.5, 6.4), y + 2, 0.6), black);
      for (const x of [x0 + 12, x1 - 12]) b.place(new THREE.CylinderGeometry(4, 4, 3, 14).rotateX(Math.PI / 2), rod, x, h, -(y + 3.2));
    }
    // pressed louvers: five columns, the two under the outlet shorter
    for (const [k, x0] of [193, 145, 97, 48, 0].entries())
      for (let n = 0; n < (k < 3 ? 9 : 7); n++) {
        const g = new THREE.CapsuleGeometry(1.7, 34, 3, 8).rotateZ(Math.PI / 2).scale(1, 1.5, 0.9);
        b.place(g, steel, x0 + 18.5, 90 + n * 10.4, -(y + 2));
      }
    // the speaker's holes
    for (let ring = 0; ring < 5; ring++) {
      const n = ring ? ring * 7 : 1;
      for (let k = 0; k < n; k++) {
        const a = (k / n) * Math.PI * 2 + ring * 0.2;
        b.place(new THREE.CylinderGeometry(0.95, 0.95, 0.5, 6).rotateX(Math.PI / 2), black, 219 + Math.cos(a) * ring * 3.9, 58 + Math.sin(a) * ring * 3.9, -(y + 2.1));
      }
    }
    for (const x of [-26, 261]) for (const h of [40, 170, 300]) b.place(new THREE.CylinderGeometry(3, 3, 1.4, 12).rotateX(Math.PI / 2), black, x, h, -(y + 2.4));
    b.box(mat(0xe8e8e6), 4, 93, y + 2, y + 2.4, 32, 76); // the rating label
    b.box(black, 8, 40, y + 2.4, y + 2.6, 36, 40);
    b.box(mat(COLOR.warn), 72, 88, y + 2.4, y + 2.6, 36, 46);
    for (const h of [54, 59, 64]) b.box(mat(0x9a9a98), 30, 88, y + 2.4, y + 2.6, h, h + 1.2);
    // in the base: network, a yellow sticker, the switch, the mains inlet
    const e = F.y1;
    b.box(black, 64, 166, e, e + 1.4, 6, 28);
    b.box(rod, 133, 148, e + 1.4, e + 2, 11, 24);
    b.box(black, 135, 146, e + 2, e + 2.2, 12, 21);
    b.box(mat(COLOR.warn), 118, 128, e + 1.4, e + 1.7, 7, 27);
    b.box(plastic, 100, 112, e + 1.4, e + 4, 9, 25);
    b.box(plastic, 70, 96, e + 1.4, e + 3, 8, 26);
    // the IFS's cable: from its end over the ring, through a clip, and in a
    // loop down to its port above the outlet
    b.box(black, 180, 196, e - 2, e + 9, 380, 402);
    b.box(plastic, 47, 61, y + 2, y + 9, 309, 324);
    const path = new THREE.CatmullRomCurve3([[322, IFS.y1, 446], [318, IFS.y1 + 30, 470], [262, IFS.y1 + 88, 484], [203, e + 2, 452], [188, e + 5, 392],
      [176, e + 12, 300], [140, e + 16, 236], [96, e + 14, 226], [62, e + 12, 268], [54, e + 4, 314]].map((v) => at(v as V)), false, 'centripetal');
    b.add(new THREE.TubeGeometry(path, 80, 2.6, 8), black);
    b.place(new THREE.BoxGeometry(12, 11, 10), black, 322, 446, -(IFS.y1 + 4));
  }

  private screen(): void {
    const g = new THREE.Group(), b = new Batch();
    const { black } = this.m;
    const house = mat(COLOR.screen, { roughness: 0.45, metalness: 0.05 });
    b.add(new RoundedBoxGeometry(130, 73, 20, 4, 9), house);
    b.box(black, -49.5, 49.5, -10.2, -9.5, -29.5, 29.5);
    b.box(black, 64, 65.6, -4, 4, 4, 18); // its USB socket
    b.into(g);
    const t = screenTexture();
    const face = new THREE.Mesh(new THREE.PlaneGeometry(93, 56), t
      ? new THREE.MeshStandardMaterial({ map: t, emissive: 0xffffff, emissiveMap: t, emissiveIntensity: 0.55, roughness: 0.2 })
      : house);
    face.position.z = 10.4;
    this.screenFace = face;
    g.add(face);
    g.position.set(201, 414, -F.y0 + 20);
    g.rotation.x = -0.35;
    this.root.add(g);
    const arm = new Batch();
    arm.box(black, 180, 222, F.y0 - 12, F.y0 + 2, 392, 408);
    arm.into(this.root);
  }

  private zAxis(): void {
    const b = new Batch(), { rod, black, motor } = this.m;
    for (const [x, y] of SHAFTS) b.cyl(rod, 3.5, x, y, F.base, 291, 14);
    for (const [x, y] of SCREWS) {
      const s = new THREE.Group(), sb = new Batch();
      sb.cyl(rod, 3.4, 0, 0, F.base, 288, 12);
      // the thread, one turn in 8 mm: its turning shows
      const pts = Array.from({ length: 31 * 12 + 1 }, (_, i) => new THREE.Vector3(3.6 * Math.cos((i * Math.PI) / 6), F.base + (i * 8) / 12 - 3, 3.6 * Math.sin((i * Math.PI) / 6)));
      sb.add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 31 * 12, 0.7, 4), rod);
      sb.into(s);
      s.position.set(x, 0, -y);
      this.screws.push(s);
      this.root.add(s);
    }
    // their upper holders
    b.box(black, F.x0 + 4, -30, -8, 46, 288, 300);
    b.box(black, 257, F.x1 - 4, -8, 46, 288, 300);
    b.box(black, 75, 160, 248, 274, 287, 296);
    b.box(motor, 167, 209, 251, 293, 6, F.base + 2);
    b.into(this.root);
  }

  private buildBed(): void {
    const b = new Batch(), { tray, black, gray } = this.m;
    // plate: textured PEI, its tab at the front
    const plate = roundRect(new THREE.Shape(), -7, 228, -8, 227, 6);
    b.add(standing(plate, -1.2, 0), this.bedHeat);
    b.box(this.bedHeat, 52, 168, -16, -8, -1.2, 0);
    b.box(tray, 47, 174, -30, -13, -7, 3);
    b.add(standing(roundRect(new THREE.Shape(), -10, 230, -11, 230, 12), -20, -2.6), tray);
    b.box(black, -4, 225, -5, 224, -2.6, -1.2);
    for (const x of [-10, 218]) { // the plate's stops at the back
      b.box(tray, x, x + 12, 227, 231, -4, 4);
      b.box(tray, x < 0 ? x : x + 9, x < 0 ? x + 3 : x + 12, 217, 231, -4, 4);
    }
    b.box(gray, 230, 248, 120, 170, -20, -8);
    for (const x of [12.5, 202]) for (const y of [12.5, 202]) {
      b.cyl(black, 17, x, y, -36, -27, 24);
      b.cyl(this.m.rod, 2, x, y, -28, -18, 8);
    }
    // arms and carriages to the three screws
    for (const [sx, sy] of SCREWS) {
      if (sy > 100) {
        b.box(black, 85, 141, sy - 14, sy + 12, -38, -8);
        b.box(black, 80, 146, 215, sy - 10, -30, -20);
      } else {
        b.box(black, sx - 13, sx + 13, -8, sy + 14, -38, -8);
        b.box(black, sx < 0 ? sx : 220, sx < 0 ? 5 : sx, 4, 40, -30, -20);
        b.box(mat(0x3fae5a), sx - 5, sx + 5, -8.6, -8, -28, -16); // the arrow stickers
      }
    }
    b.into(this.bed);
    const print = label('Textured PEI Plate', 88, 7, '#efe7d8', 0.8, '600');
    print.rotation.set(-Math.PI / 2, 0, 0);
    print.position.set(178, 0.15, 2);
    this.bed.add(print);
  }

  private gantry(): void {
    const b = new Batch(), bb = new Batch(), { rod, black, motor, plastic } = this.m;
    // Y: a rod to each side
    for (const x of Y_ROD) {
      const [x0, x1] = x < CX ? [x - 26, x + 15] : [x - 15, x + 26]; // the rod's and the belts' corner
      const g = new THREE.CylinderGeometry(4, 4, BELT.back - BELT.front + 26, 14).rotateX(Math.PI / 2);
      b.place(g, rod, x, 356.5, -(BELT.front + BELT.back) / 2);
      b.box(plastic, x0, x1, F.y0 + 6, F.y0 + 21, 338, 376); // front idler blocks
      b.box(plastic, x0, x1, BELT.back + 9, BELT.back + 18, 338, 376);
    }
    // the motors hang at the rear corners, one belt lower than the other
    [[BELT.xl, BELT_H[0]], [BELT.xr, BELT_H[1]]].forEach(([x, h], i) => {
      b.box(motor, x + (i ? -34 : -8), x + (i ? 8 : 34), BELT.back - 21, BELT.back + 21, h - 48, h - 12);
      b.box(rod, x + (i ? -34 : -8), x + (i ? 8 : 34), BELT.back - 21, BELT.back + 21, h - 12, h - 8);
      const p = new THREE.Group(), pb = new Batch();
      pb.cyl(rod, BELT.r - 0.75, 0, 0, -4, 4, 20);
      pb.cyl(rod, 8, 0, 0, 4, 5, 20);
      pb.cyl(rod, 8, 0, 0, -5, -4, 20);
      pb.box(black, -1, 1, -7, 7, 5, 5.6);
      pb.into(p);
      p.position.set(x, h, -BELT.back);
      this.pulleys.push(p);
      this.root.add(p);
    });
    // idlers in the corners the motors aren't in
    for (const [x, y, h] of [[BELT.xl, BELT.front, 0], [BELT.xr, BELT.back, 0], [BELT.xr, BELT.front, 1], [BELT.xl, BELT.back, 1]]) {
      b.cyl(rod, BELT.r - 0.75, x, y, BELT_H[h] - 5, BELT_H[h] + 5, 18);
      for (const f of [-4.5, 4.5]) b.cyl(rod, 8, x, y, BELT_H[h] + f - 0.5, BELT_H[h] + f + 0.5, 20);
    }
    b.into(this.root);
    // the beam: two round rods between ribbed end blocks
    for (const up of [ROD.hi, ROD.lo]) bb.cylX(rod, ROD.r, -30, 262, ROD.y, NOZZLE + up, 16);
    for (const [x0, x1] of [[-52, -26], [252, 282]]) {
      bb.box(black, x0, x1, ROD.y - 19, ROD.y + 19, NOZZLE + 20, NOZZLE + 37);
      bb.box(black, x0, x1, ROD.y - 19, ROD.y + 19, NOZZLE + 74, NOZZLE + 90);
      bb.box(black, x0, x1, ROD.y + 9, ROD.y + 19, NOZZLE + 37, NOZZLE + 74);
      for (let y = ROD.y - 16; y < ROD.y + 18; y += 6) bb.box(plastic, x0 - 0.8, x1 + 0.8, y, y + 2, NOZZLE + 75, NOZZLE + 89);
    }
    // the beam's idlers, one to a belt at each end (at Y 0 of the beam)
    for (const [i, stops] of this.beltStops(0, 0).entries()) for (const w of [stops[1], stops[5]]) {
      bb.cyl(rod, BELT.rb - 0.75, w.x, w.y, BELT_H[i] - 4, BELT_H[i] + 4, 18);
      for (const f of [-4.5, 4.5]) bb.cyl(rod, BELT.rb + 0.6, w.x, w.y, BELT_H[i] + f - 0.5, BELT_H[i] + f + 0.5, 18);
      bb.cyl(rod, 2, w.x, w.y, NOZZLE + 30, NOZZLE + 78, 10); // its shaft
    }
    bb.into(this.beam);
    const beltM = mat(0x17181b, { roughness: 0.85, metalness: 0 });
    for (let i = 0; i < 2; i++) {
      this.belts.push(new Belt(6.5, 1.5, beltM));
      this.root.add(this.belts[i].mesh);
    }
  }

  private buildHead(): void {
    const b = new Batch(), { head, black, rod, warn, gray } = this.m;
    const y0 = -25, y1 = 50, x = 5; // the cover's front, its back, its middle
    b.add(new RoundedBoxGeometry(60, 78, y1 - y0, 5, 9).translate(x, 26 + 39, -(y0 + y1) / 2), head);
    // the air duct below the seam, open around the nozzle
    const low = new THREE.Shape();
    low.moveTo(x - 30, 31);
    low.lineTo(x - 30, 10);
    low.quadraticCurveTo(x - 29, 3.5, x - 22, 3.5);
    low.lineTo(-13, 3.5);
    low.lineTo(-9, 12.5);
    low.lineTo(9, 12.5);
    low.lineTo(13, 3.5);
    low.lineTo(x + 22, 3.5);
    low.quadraticCurveTo(x + 29, 3.5, x + 30, 10);
    low.lineTo(x + 30, 31);
    b.add(facing(low, y0 + 1, 16), head);
    b.box(head, x - 30, x - 15, y0 + 17, 26, 6, 31);
    b.box(head, x + 15, x + 30, y0 + 17, 26, 6, 31);
    b.box(black, x - 30.2, x + 30.2, y0 - 0.2, y1 - 8, 30, 30.8); // the seam
    // blower: louvers around the intake
    const front = -y0 + 0.1;
    for (let i = 0; i < 45; i++) {
      const g = new THREE.BoxGeometry(6, 0.9, 0.6).translate(20.8, 0, 0).rotateZ((i / 45) * Math.PI * 2 + 0.0);
      b.add(g.translate(x, 63, front), black);
    }
    b.place(new THREE.CylinderGeometry(17.5, 17.5, 0.8, 36).rotateX(Math.PI / 2), black, x, 63, front - 0.1);
    // three warning triangles on their label
    b.box(mat(0xe9e9e6), x - 15, x + 15, y0 - 0.25, y0, 32, 41.5);
    for (const dx of [-9.5, 0, 9.5]) {
      const t = new THREE.Shape([new THREE.Vector2(-4.4, 0), new THREE.Vector2(4.4, 0), new THREE.Vector2(0, 7.8)]);
      b.add(extrude(t, 0.4).translate(x + dx, 32.8, front + 0.1), warn);
    }
    // the cutter's lever at the left
    b.box(black, x - 33, x - 29, -16, 4, 58, 92);
    b.place(new THREE.BoxGeometry(3, 32, 12), black, x - 33.5, 76, 6, 0, 0, 0.07);
    // right: the hotend fan's grille
    b.box(black, x + 29.6, x + 30.4, -4, 24, 36, 64);
    for (let h = 38; h < 63; h += 4) b.box(gray, x + 30, x + 31, -3, 23, h, h + 1.6);
    // behind: the carriage on the two rods
    for (const up of [ROD.hi, ROD.lo]) b.cylX(black, 8, x - 24, x + 24, ROD.y, up, 16);
    // hotend: silicone sock, heater block
    b.box(mat(0xb87349, { metalness: 0.7, roughness: 0.4 }), -9, 9, -7, 9, 10, 17);
    b.box(black, -10, 10, -8, 10, 4.4, 11);
    b.cyl(rod, 2.2, 0, 0, 14, 34, 12);
    // the cable's collar at the back right
    b.cyl(gray, 6.5, x + 17, 34, HEAD_TOP - 2, HEAD_TOP + 9, 16);
    // the 4-to-1: a gray cone at the front left
    b.place(new THREE.CylinderGeometry(7.5, 4.5, 38, 18), gray, CONE[0], CONE[2] - 6, -CONE[1]);
    b.into(this.head);
    const tip = new THREE.Mesh(new THREE.CylinderGeometry(3.6, 0.7, 4.6, 16), this.nozzleTip);
    tip.position.y = 2.3;
    this.head.add(tip);
    const { fan, rotor } = makeFan(12, black, mat(0x3a3d43), 11);
    fan.rotation.x = Math.PI / 2;
    fan.position.set(x, 63, front + 0.6);
    this.fanBlades = rotor;
    this.head.add(fan);
  }

  private ifs(): void {
    const b = new Batch(), { gray, black, steel } = this.m;
    const cy = (IFS.y0 + IFS.y1) / 2, ch = (IFS.h0 + IFS.h1) / 2, w = IFS.x1 - IFS.x0;
    b.add(new RoundedBoxGeometry(w, IFS.h1 - IFS.h0, IFS.y1 - IFS.y0, 5, 9).translate(IFS.x0 + w / 2, ch, -cy), gray);
    b.box(black, IFS.x - 7, IFS.x + 7, IFS.y - 36, IFS.y + 36, IFS.h1 - 0.4, IFS.h1 + 0.5);
    b.box(black, IFS.x - 7, IFS.x + 7, IFS.y - 36, IFS.y + 36, IFS.h0 - 0.5, IFS.h0 + 0.4);
    b.box(steel, F.x1 - 1, F.x1 + 2, cy - 27, cy + 27, 362, 430); // its mount
    b.place(new THREE.CylinderGeometry(27, 27, 6, 28).rotateZ(Math.PI / 2), gray, F.x1 + 3, 414, -cy);
    for (let i = 0; i < 5; i++) b.box(black, IFS.x0 + 12, IFS.x1 - 12, IFS.y1 - 0.2, IFS.y1 + 0.4, 420 + i * 5, 422 + i * 5);
    const outletY = (slot: number) => IFS.y + (slot - 1.5) * IFS.pitch; // 1 at the front
    for (let i = 0; i < 4; i++) {
      const [y, h] = HOLDERS[i];
      // the holder: a disc on the pillar, a three-sided core
      b.place(new THREE.CylinderGeometry(29, 29, 7, 28).rotateZ(Math.PI / 2), gray, F.x1 + 3.5, h, -y);
      b.place(new THREE.CylinderGeometry(20, 20, 92, 6).rotateZ(Math.PI / 2), gray, F.x1 + 53, h, -y);
      b.place(new THREE.CylinderGeometry(20, 17, 6, 6).rotateZ(Math.PI / 2), gray, F.x1 + 101, h, -y);
      const n = label(String(i + 1), 9, 9, '#ffffff', 0.9);
      const dot = new THREE.Mesh(new THREE.CircleGeometry(6, 20), mat(COLOR.sticker));
      for (const o of [dot, n]) {
        o.position.set(F.x1 + 104.2 + (o === n ? 0.2 : 0), h, -y);
        o.rotation.y = Math.PI / 2;
        this.root.add(o);
      }
      // its spool, turning
      const s = new THREE.Group(), sb = new Batch();
      const flange = new THREE.Shape();
      flange.absarc(0, 0, SPOOL.r, 0, Math.PI * 2, false);
      const bore = new THREE.Path();
      bore.absarc(0, 0, 27, 0, Math.PI * 2, true);
      flange.holes.push(bore);
      for (let k = 0; k < 6; k++) {
        const a = (k * Math.PI) / 3, hole = new THREE.Path();
        hole.absarc(0, 0, 84, a + 0.12, a + 0.92, false);
        hole.absarc(0, 0, 47, a + 0.86, a + 0.18, true);
        flange.holes.push(hole);
      }
      for (const x0 of [0, SPOOL.w - 3]) sb.add(sideways(flange, x0, 3, 40), black);
      sb.place(new THREE.CylinderGeometry(82, 82, SPOOL.w - 8, 64, 1, false).rotateZ(Math.PI / 2), this.windings[i], SPOOL.w / 2, 0, 0);
      sb.into(s);
      s.position.set(SPOOL.x, h, -y);
      this.spools.push(s);
      this.root.add(s);
      // the filament from the spool to its inlet, below the box
      const front = y < CY, top = h > 200;
      const inlet = at([IFS.x, outletY(i), IFS.h0 - 18]);
      const off = at([SPOOL.x + SPOOL.w / 2, y + (front ? 82 : -82), h]);
      const lane = top ? 0.5 : 0.35;
      const path = new THREE.CubicBezierCurve3(off, off.clone().add(new THREE.Vector3(0, top ? 24 : 150, 0)),
        inlet.clone().add(new THREE.Vector3(0, -60 * (1 + lane), 0)), inlet);
      b.add(new THREE.TubeGeometry(path, 30, 0.95, 6), this.strandM[i]);
      b.cyl(mat(COLOR.tube, { roughness: 0.4 }), 2, IFS.x, outletY(i), IFS.h0 - 20, IFS.h0 + 1, 10);
      this.tubes.push(new Hose(2, this.m.tube, 48));
      this.strands.push(new Hose(0.95, this.strandM[i], 48));
      this.root.add(this.tubes[i].mesh, this.strands[i].mesh);
      this.tubes[i].mesh.renderOrder = 2;
    }
    this.root.add(this.cable.mesh, this.clip);
    b.into(this.root);
    const marks = label('↑ 1 2 3 4', 84, 17, '#33383b', 0.8, '600');
    marks.rotation.y = Math.PI / 2;
    marks.position.set(IFS.x1 + 0.2, IFS.h0 + 18, -cy);
    this.root.add(marks);
  }

  private buildEnclosure(): void {
    const b = new Batch(), p = new Batch(), { print, black } = this.m;
    const o = E.out, x0 = F.x0 - o, x1 = F.x1 + o, y0 = F.y0 - o, y1 = F.y1 + o;
    const clear = glass(0xbfd0dc, 0.1), t = 3;
    // pillar covers, three pieces to a corner, 1 mm between them
    for (const [cx, cy, sx, sy] of [[x0, y0, -1, -1], [x1, y0, 1, -1], [x0, y1, -1, 1], [x1, y1, 1, 1]]) {
      for (let i = 0; i < 3; i++) {
        b.add(standing(leg(cx, cy, sx, sy, 46, 46, 4, 20), E.joints[i] + 0.5, E.joints[i + 1] - 0.5), print);
        for (const f of [0.2, 0.8]) {
          const h = E.joints[i] + f * (E.joints[i + 1] - E.joints[i]);
          b.place(new THREE.CylinderGeometry(3, 3, 1.4, 12).rotateX(Math.PI / 2), black, cx - sx * 34, h, -(cy + sy * 0.4));
          b.place(new THREE.CylinderGeometry(3, 3, 1.4, 12).rotateZ(Math.PI / 2), black, cx + sx * 0.4, h, -(cy - sy * 34));
        }
      }
    }
    // the lid's ring, in four printed quarters, the lid in it
    const ring = roundRect(new THREE.Shape(), x0, x1, y0, y1, E.corner);
    ring.holes.push(roundRect(new THREE.Path(), x0 + 24, x1 - 24, y0 + 24, y1 - 24, 12));
    b.add(standing(ring, E.joints[3] + 0.5, E.top), print);
    for (const [ax, ay, bx, by] of [[CX - 0.5, y0 - 0.3, CX + 0.5, y0 + 24.3], [CX - 0.5, y1 - 24.3, CX + 0.5, y1 + 0.3], [x0 - 0.3, CY - 0.5, x0 + 24.3, CY + 0.5], [x1 - 24.3, CY - 0.5, x1 + 0.3, CY + 0.5]]) b.box(black, ax, bx, ay, by, E.joints[3], E.top + 0.3);
    p.add(standing(roundRect(new THREE.Shape(), x0 + 20, x1 - 20, y0 + 20, y1 - 20, 14), E.top - 5, E.top - 2), clear);
    b.cyl(print, 15.7, CX - 30, y0 + 38, E.top - 2, E.top + 9.5, 6); // its knob
    // the panels
    const inX0 = x0 + 44, inX1 = x1 - 44;
    p.box(clear, inX0, inX1, y0 + 1, y0 + 1 + t, 432, E.joints[3]); // front, over the strip
    p.box(clear, inX0, inX1, y1 - 1 - t, y1 - 1, F.top, E.joints[3]);
    p.box(clear, x0 + 1, x0 + 1 + t, y0 + 44, y1 - 44, F.base, E.joints[3]);
    const right = roundRect(new THREE.Shape(), y0 + 44, y1 - 44, F.base, E.joints[3], 1);
    const slot = (k: number) => {
      // the tubes' opening: a long oval, a little higher at the back
      const path = new THREE.Path(), a = 0.12, l = 58 + k, r = 16 + k;
      const c = Math.cos(a), s = Math.sin(a);
      const pt = (u: number, v: number): [number, number] => [WINDOW.y + u * c - v * s, WINDOW.h + u * s + v * c];
      for (let i = 0; i <= 28; i++) {
        const q = (i / 28) * Math.PI * 2, u = Math.cos(q) * r + (Math.cos(q) >= 0 ? l - r : r - l), v = Math.sin(q) * r;
        if (i) path.lineTo(...pt(u, v));
        else path.moveTo(...pt(u, v));
      }
      return path;
    };
    right.holes.push(slot(0));
    p.add(sideways(right, x1 - 1 - t, t), clear);
    const frame = new THREE.Shape(slot(7).getPoints());
    frame.holes.push(slot(-1));
    b.add(sideways(frame, x1 - 2, 6), print);
    // the strip with the name, under the screen
    b.box(print, inX0, inX1, y0, y0 + 4, 392, 432);
    // the door: hinged at the left, its handle at the right
    p.box(clear, inX0 + 2, inX1 + 16, y0 - 6, y0 - 2.5, 60, 396);
    for (const h of [96, 366]) {
      b.box(print, inX0 - 14, inX0 + 21, y0 - 12, y0 - 0.5, h - 15, h + 15);
      b.cyl(black, 3, inX0 + 3, y0 - 12, h - 15, h + 15, 12);
    }
    b.add(new RoundedBoxGeometry(18, 48, 18, 4, 7).translate(inX1 + 4, 190, -(y0 - 15)), print);
    b.into(this.enclosure);
    p.into(this.enclosure, 4);
    const name = label('AD5X', 70, 24, '#e6e4ea');
    name.position.set(38, 411, -y0 + 0.3);
    this.enclosure.add(name);
  }

  // The belts' pulleys with the head at x, y. CoreXY: each belt from the
  // head to the beam's idler on its motor's side, forward to the corner,
  // back outside to the motor, across the back, and forward on the other
  // side to the beam and the head
  private beltStops(x: number, y: number): [Wrap[], Wrap[]] {
    const { xl, xr, front, back, r, rb } = BELT, line = y + BELT.y;
    const loop = (near: number, far: number, s: 1 | -1): Wrap[] => {
      const t: 1 | -1 = s === 1 ? -1 : 1; // which way round
      return [
        { x: x + 5 - s * 16, y: line },
        { x: near + s * (r + rb), y: line - rb, r: rb, turn: s },
        { x: near, y: front, r, turn: t },
        { x: near, y: back, r, turn: t },
        { x: far, y: back, r, turn: t },
        { x: far + s * (r - rb), y: line + rb, r: rb, turn: t },
        { x: x + 5 + s * 16, y: line },
      ];
    };
    return [loop(xl, xr, 1), loop(xr, xl, -1)];
  }

  /** Which channels have a spool (an engine that reports no strands: scene.ts setLanes) */
  setLanes(lanes: { lane: number; loaded: boolean }[]): void {
    this.lanes ??= [true, true, true, true];
    for (const l of lanes) if (l.lane >= 1 && l.lane <= 4) this.lanes[l.lane - 1] = l.loaded;
    this.tipsAt = [];
  }

  /** The printer's power: the touchscreen dark without it */
  setPowered(on: boolean): void {
    if (this.screenFace) this.screenFace.visible = on;
  }

  private hoses(x: number, y: number, f: Filaments | null): void {
    const moved = !(Math.abs(this.hoseAt.x - x) + Math.abs(this.hoseAt.y - y) <= 1);
    if (moved) {
      this.hoseAt.set(x, y);
      const cone = at([x + CONE[0], y + CONE[1], NOZZLE + CONE[2] + 12]);
      this.curves = [0, 1, 2, 3].map((i) => {
        const oy = IFS.y + (i - 1.5) * IFS.pitch, end = cone.clone().add(new THREE.Vector3((i % 2 ? 2 : -2), 0, i < 2 ? 2 : -2));
        const start = at([IFS.x, oy, IFS.h1]);
        const pts = this.closed
          ? [start, at([IFS.x - 3, oy, IFS.h1 + 18]), at([F.x1 + E.out, WINDOW.y + (i - 1.5) * 15, WINDOW.h + 2 + i]),
            at([x + (F.x1 - x) * 0.45, y + (WINDOW.y - y) * 0.45 + (i - 1.5) * 6, 540 + i * 2])]
          : [start, at([IFS.x - 6, oy, IFS.h1 + 60]), at([x + (IFS.x - x) * 0.72, y + (oy - y) * 0.72, 592 + i * 3]), at([x + (IFS.x - x) * 0.34, y + (oy - y) * 0.34, 590 + i * 3])];
        return new THREE.CatmullRomCurve3([...pts, end.clone().add(new THREE.Vector3(0, 46, 0)), end], false, 'centripetal');
      });
      this.curves.forEach((c, i) => this.tubes[i].set(c));
      // the clip that holds them together over the head
      const c = this.curves[1], u = this.closed ? 0.86 : 0.84;
      this.clip.position.copy(c.getPointAt(u)).add(new THREE.Vector3(2, 0, 0));
      this.clip.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), c.getTangentAt(u));
      // the head's cable to its grommet at the back right of the ring
      this.cable.set(new THREE.CatmullRomCurve3([at([x + 22, y + 34, NOZZLE + HEAD_TOP + 8]), at([x + 24, y + 38, NOZZLE + 190]),
        at([(x + 226) / 2, (y + 290) / 2, 532]), at([228, 292, 474]), at([230, 302, F.top - 4])], false, 'centripetal'));
    }
    for (let i = 0; i < 4; i++) {
      const tip = f ? f.tips[i] : this.lanes && !this.lanes[i] ? null : 530; // nothing reports: parked near the 4-to-1
      if (!moved && (i in this.tipsAt && this.tipsAt[i] === tip || (tip !== null && this.tipsAt[i] != null && Math.abs(this.tipsAt[i]! - tip) < 1))) continue;
      this.tipsAt[i] = tip;
      const share = tip === null ? 0 : Math.max(0, Math.min(1, tip / ((f?.tubes[i] ?? 600) - 30)));
      this.strands[i].set(this.curves[i], 0, share);
    }
  }

  /** The slots' colors as the printer has them (null: not set, the one before stays) */
  private paint(colors: (number | null)[]): void {
    colors.forEach((c, i) => {
      if (c === null || i > 3 || this.toolColors[i] === c) return;
      this.toolColors[i] = c;
      this.strandM[i].color.setHex(c);
      this.windings[i].color.setHex(c);
    });
  }

  update(pos: ArrayLike<number>, _dt: number, printer: { profile: PrinterProfile; filaments?: Filaments | null; spoolColors?: (number | null)[] | null }): void {
    if (printer.spoolColors) this.paint(printer.spoolColors);
    const x = pos[0], y = pos[1];
    this.head.position.set(x, NOZZLE, -y);
    this.beam.position.z = -y;
    const rd = printer.profile.rotationDistance.ab;
    this.pulleys[0].rotation.y = ((x + y) / rd) * Math.PI * 2;
    this.pulleys[1].rotation.y = ((x - y) / rd) * Math.PI * 2;
    for (const s of this.screws) s.rotation.y = (pos[2] / 8) * Math.PI * 2;
    if (this.beltAt.x !== x || this.beltAt.y !== y) {
      this.beltAt.set(x, y);
      this.beltStops(x, y).forEach((stops, i) => this.belts[i].set(stops, BELT_H[i]));
    }
    const f = printer.filaments ?? null;
    this.hoses(x, y, f);
    this.spools.forEach((s, i) => {
      s.visible = f ? f.tips[i] !== null : this.lanes?.[i] ?? true;
      s.rotation.x = ((f?.used[i] ?? 0) / 82) * (HOLDERS[i][0] < CY ? -1 : 1);
    });
  }
}
