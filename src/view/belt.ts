// A toothed belt around its pulleys: a flat band along a path of straight
// runs, each touching the pulleys at its two ends, and arcs around them.
// The path starts and ends at the belt's clamps on the head; the teeth are
// counted from the first clamp, so they move over the pulleys as the head
// does. Seen from above, X to the right and Y to the back.
//
// Copyright (C) 2026  Hunter Laux
// This file may be distributed under the terms of the GNU GPLv3 license.

import * as THREE from 'three';

/** A pulley: its center, the radius to the belt's middle, and which way the
 * belt turns around it: 1 counterclockwise (the pulley on the belt's left),
 * -1 clockwise. A clamp has no radius */
export interface Wrap { x: number; y: number; r?: number; turn?: 1 | -1 }
/** A point of the path, the belt's direction there (rad), the way along it (mm) */
export interface BeltPoint { x: number; y: number; a: number; s: number }

export const ARC_STEPS = 12;

/** The belt's path past the pulleys in order: two points to a clamp, ARC_STEPS + 1 to a pulley */
export function beltPath(stops: Wrap[], steps = ARC_STEPS): BeltPoint[] {
  const k = (w: Wrap): number => (w.r ?? 0) * (w.turn ?? 1);
  // each straight run's direction: it touches both circles
  const dirs: number[] = [];
  for (let i = 0; i + 1 < stops.length; i++) {
    const a = stops[i], b = stops[i + 1], dx = b.x - a.x, dy = b.y - a.y;
    const m = Math.max(Math.hypot(dx, dy), 1e-6);
    dirs.push(Math.atan2(dy, dx) - Math.asin(Math.max(-1, Math.min(1, (k(b) - k(a)) / m))));
  }
  const out: BeltPoint[] = [];
  let s = 0;
  const push = (x: number, y: number, a: number): void => {
    const p = out[out.length - 1];
    if (p) s += Math.hypot(x - p.x, y - p.y);
    out.push({ x, y, a, s });
  };
  stops.forEach((w, i) => {
    const r = w.r ?? 0, t = w.turn ?? 1;
    const from = i ? dirs[i - 1] : dirs[0], to = i < dirs.length ? dirs[i] : from;
    if (!r) {
      push(w.x, w.y, i ? from : to);
      return;
    }
    let sweep = (t * (to - from)) % (2 * Math.PI);
    if (sweep < 0) sweep += 2 * Math.PI;
    if (sweep > 2 * Math.PI - 0.02) sweep = 0; // straight past it
    for (let j = 0; j <= steps; j++) {
      const a = from + (t * sweep * j) / steps;
      // the pulley is on the left of a counterclockwise belt
      push(w.x + t * r * Math.sin(a), w.y - t * r * Math.cos(a), a);
    }
  });
  return out;
}

const PITCH = 2; // GT2

/** The band's mesh; set() lays it along a path */
export class Belt {
  mesh: THREE.Mesh;
  private pos = new Float32Array(0);
  private nor = new Float32Array(0);
  private uv = new Float32Array(0);

  constructor(private height: number, private thick: number, material: THREE.Material) {
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), material);
    this.mesh.frustumCulled = false; // it moves without new bounds
  }

  set(stops: Wrap[], h: number): void {
    const path = beltPath(stops), n = path.length, g = this.mesh.geometry;
    if (this.pos.length !== n * 24) {
      this.pos = new Float32Array(n * 24);
      this.nor = new Float32Array(n * 24);
      this.uv = new Float32Array(n * 16);
      g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(this.nor, 3));
      g.setAttribute('uv', new THREE.BufferAttribute(this.uv, 2));
      const ix: number[] = [];
      for (let i = 0; i + 1 < n; i++) for (let f = 0; f < 4; f++) {
        const a = i * 8 + f * 2, b = a + 8;
        ix.push(a, b, a + 1, a + 1, b, b + 1);
      }
      g.setIndex(ix);
    }
    const t = this.thick / 2, z = this.height / 2;
    // the band's corners around its section, in (left of the belt, up)
    const faces = [[[t, -z], [t, z], [1, 0]], [[t, z], [-t, z], [0, 1]], [[-t, z], [-t, -z], [-1, 0]], [[-t, -z], [t, -z], [0, -1]]];
    path.forEach((p, i) => {
      const lx = -Math.sin(p.a), ly = Math.cos(p.a);
      faces.forEach(([c0, c1, nn], f) => [c0, c1].forEach(([l, up], e) => {
        const v = i * 8 + f * 2 + e;
        this.pos.set([p.x + lx * l, h + up, -(p.y + ly * l)], v * 3);
        this.nor.set([lx * nn[0], nn[1], -ly * nn[0]], v * 3);
        this.uv.set([p.s / PITCH, e], v * 2);
      }));
    });
    for (const name of ['position', 'normal', 'uv']) g.getAttribute(name).needsUpdate = true;
  }
}
