// SPDX-License-Identifier: GPL-3.0-or-later
// A Creator 5 toolhead's filament (src/emu/c5filament.js)
import { describe, expect, it } from 'vitest';
import { AT, C5Filament } from '../src/emu/c5filament.js';

const ORANGE = { color: 0xff8000, type: 'PLA' }, BLUE = { color: 0x0000ff, type: 'PETG' };
const change = (f: C5Filament) => [f.hand('cut', 25), f.hand('pull', 25), f.hand('feed', 25, BLUE)];

describe("a Creator 5 toolhead's filament", () => {
  it('prints: what goes in at the wheel comes out, hot only', () => {
    const f = new C5Filament(ORANGE);
    expect(f.extrude(10, 210)).toBe(10);
    expect(f.out).toBe(10);
    expect(f.extrude(10, 25)).toBe(0); // cold: the gear slips
    expect([f.out, f.slipped]).toEqual([10, 10]);
  });
  it('a retract and its return put nothing out', () => {
    const f = new C5Filament(ORANGE);
    f.extrude(-2, 210); f.extrude(2, 210);
    expect(f.out).toBeCloseTo(0);
  });
  it('cold and uncut it does not come out; cut, it does', () => {
    const f = new C5Filament(ORANGE);
    expect(f.hand('pull', 25)).toBe(false);
    expect(f.note).toMatch(/Cut it first/);
    expect(f.hand('feed', 25, BLUE)).toBe(false);
    expect(change(f)).toEqual([true, true, true]);
    expect(f.pieces.map((p) => [p.lo, p.hi, p.color])).toEqual([[0, AT.blade, ORANGE.color], [AT.blade, Infinity, BLUE.color]]);
  });
  it('without filament the switch is open and the motor moves nothing', () => {
    const f = new C5Filament(ORANGE);
    f.hand('cut', 25); f.hand('pull', 25);
    expect([f.atSwitch, f.extrude(20, 210), f.out]).toEqual([false, 0, 0]);
  });
  it('after a change the old piece comes first, then a mix, then the new color', () => {
    const f = new C5Filament(ORANGE);
    change(f);
    f.extrude(AT.blade, 230);
    expect(f.melt).toEqual([255, 128, 0]); // the piece below the blade: still all old
    expect(f.old).toBe(1);
    f.extrude(12, 230);
    expect(f.old).toBeCloseTo(0.37, 2);
    f.extrude(36, 230);
    expect(f.old).toBeLessThan(0.02);
    expect([f.color & 255, f.type]).toEqual([252, 'PETG']);
  });
  it('small steps mix as one big one does', () => {
    const a = new C5Filament(ORANGE), b = new C5Filament(ORANGE);
    change(a); change(b);
    a.extrude(60, 230);
    for (let i = 0; i < 6000; i++) b.extrude(0.01, 230);
    expect(b.old).toBeCloseTo(a.old, 6);
    expect(b.out).toBeCloseTo(60, 6);
  });
  it('pulled out hot and whole, the nozzle keeps some of it', () => {
    const f = new C5Filament(ORANGE);
    expect([f.hand('pull', 220), f.hand('feed', 220, BLUE)]).toEqual([true, true]);
    expect(f.pieces.map((p) => [p.lo, p.hi])).toEqual([[0, AT.melt], [AT.melt, Infinity]]);
  });
});
