// @vitest-environment jsdom
// The belts in the 3D models (src/view/belt.ts): around their pulleys, not
// through them, and as long wherever the head is, as a real CoreXY belt.
//
// Copyright (C) 2026  Hunter Laux
// This file may be distributed under the terms of the GNU GPLv3 license.
import { beforeAll, describe, expect, it } from 'vitest';
import { beltPath, type BeltPoint, type Wrap } from '../src/view/belt';
import { AD5XModel } from '../src/view/ad5x';
import { Creator5Model } from '../src/view/creator5';
import { PROFILES } from '../src/sim/profiles';

beforeAll(() => {
  // the models draw labels and the belts' teeth on canvases
  HTMLCanvasElement.prototype.getContext = (() => new Proxy({}, { get: (_t, k) => (k === 'measureText' ? () => ({ width: 1 }) : k === 'canvas' ? null : () => ({ addColorStop() {} })), set: () => true })) as never;
});

// the distance from c to the run between two points of the path
const gap = (a: BeltPoint, b: BeltPoint, c: Wrap): number => {
  const dx = b.x - a.x, dy = b.y - a.y, l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((c.x - a.x) * dx + (c.y - a.y) * dy) / l)) : 0;
  return Math.hypot(a.x + t * dx - c.x, a.y + t * dy - c.y);
};

it('a belt touches a pulley where it arrives and leaves, and turns around it', () => {
  const p = beltPath([{ x: 0, y: 0 }, { x: 100, y: 10, r: 10, turn: 1 }, { x: 0, y: 20 }]);
  expect(p[0]).toMatchObject({ x: 0, y: 0 });
  expect(Math.max(...p.map((q) => q.x))).toBeCloseTo(110, 1);
  for (const q of p.slice(1, -1)) expect(Math.hypot(q.x - 100, q.y - 10)).toBeCloseTo(10, 6);
  expect(p[p.length - 1].s).toBeCloseTo(200 + Math.PI * 10, 0);
});

type Stops = [Wrap[], Wrap[]];
const models: [string, (x: number, y: number) => Stops][] = [
  ['Creator 5', (() => { let m: Creator5Model; return (x: number, y: number) => { m ??= new Creator5Model(PROFILES.find((p) => p.id === 'creator5pro')!); return (m as unknown as { beltStops(x: number, y: number): Stops }).beltStops(x - 33, y); }; })()],
  ['AD5X', (() => { let m: AD5XModel; return (x: number, y: number) => { m ??= new AD5XModel(PROFILES.find((p) => p.id === 'ad5x')!); return (m as unknown as { beltStops(x: number, y: number): Stops }).beltStops(x, y); }; })()],
];
describe.each(models)('%s', (name, stops) => {
  const { min, max } = PROFILES.find((p) => p.id === (name === 'AD5X' ? 'ad5x' : 'creator5pro'))!;
  const places: [number, number][] = [];
  for (const u of [0, 0.25, 0.5, 0.75, 1]) for (const v of [0, 0.5, 1]) places.push([min[0] + u * (max[0] - min[0]), min[1] + v * (max[1] - min[1])]);

  it('the belts are as long wherever the head is', () => {
    for (const i of [0, 1]) {
      const len = places.map(([x, y]) => { const p = beltPath(stops(x, y)[i], 200); return p[p.length - 1].s; });
      expect(Math.max(...len) - Math.min(...len)).toBeLessThan(0.05);
    }
  });

  it('no belt goes through a pulley of its own', () => {
    for (const [x, y] of places) for (const s of stops(x, y)) {
      const p = beltPath(s, 48);
      for (const c of s) if (c.r) for (let j = 1; j < p.length; j++) expect(gap(p[j - 1], p[j], c), `${name} at ${x} ${y}, pulley ${c.x} ${c.y}`).toBeGreaterThan(c.r - 0.1);
    }
  });

  it('no belt touches itself', () => {
    for (const [x, y] of places) for (const s of stops(x, y)) {
      const p = beltPath(s, 24);
      for (let i = 1; i < p.length; i++) for (let j = i + 2; j < p.length; j++) {
        const cross = (a: BeltPoint, b: BeltPoint, c: BeltPoint): number => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
        const [a, b, c, d] = [p[i - 1], p[i], p[j - 1], p[j]];
        const hit = cross(a, b, c) * cross(a, b, d) < -1e-6 && cross(c, d, a) * cross(c, d, b) < -1e-6;
        expect(hit, `${name} at ${x} ${y}`).toBe(false);
      }
    }
  });
});
