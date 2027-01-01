// SPDX-License-Identifier: GPL-3.0-or-later
// The panel for a toolhead in somebody's hand (src/view/hands.ts)
import { describe, expect, it } from 'vitest';
import { filamentOffer, offer } from '../src/view/hands';
import { C5Filament } from '../src/emu/c5filament.js';

const s = { inHand: [], nozzleOut: [], dirty: [0, 0, 0, 0], temps: [25, 25, 25, 25], note: '', filaments: [] };
const can = (o: { text: string; actions: [string, string][] }) => o.actions.map(([a]) => a);

describe('hands on a toolhead', () => {
  it('in its dock: it can be taken off', () => {
    expect(can(offer(s, 1, -1))).toEqual(['take', 'smear']);
    expect(offer(s, 1, -1).text).toBe('T1 is in its dock. The nozzle is clean.');
  });
  it('on the carriage: only its nozzle can get dirty', () => {
    expect(can(offer(s, 1, 1))).toEqual(['smear']);
    expect(offer({ ...s, dirty: [0, 0.15, 0, 0] }, 1, 1)).toEqual({ text: 'T1 is on the carriage. The printer puts it back itself. Plastic sticks to the nozzle.', actions: [] });
  });
  it('in the hand: wiped when dirty, the nozzle out, back', () => {
    const h = { ...s, inHand: [1], dirty: [0, 0.15, 0, 0], temps: [25, 219.6, 25, 25] };
    expect(can(offer(h, 1, -1))).toEqual(['wipe', 'out', 'back']);
    expect(offer(h, 1, -1).text).toBe('T1 is in your hand, nozzle 220 °C. Plastic sticks to the nozzle.');
    expect(can(offer({ ...h, dirty: [0, 0, 0, 0] }, 1, -1))).toEqual(['smear', 'out', 'back']);
    expect(can(offer({ ...h, nozzleOut: [1] }, 1, -1))).toEqual(['in', 'back']);
  });
});

describe("a toolhead's filament", () => {
  it('cut, pulled out, a new one pushed in, purged', () => {
    const f = new C5Filament({ color: 0xff0000, type: 'PLA' });
    const o = () => filamentOffer({ ...s, filaments: [f.state()] }, 0);
    expect(o().text).toBe('PLA filament.');
    expect(can(o())).toEqual(['cut', 'pull']);
    f.hand('cut', 25);
    expect(can(o())).toEqual(['pull']);
    f.hand('pull', 25);
    expect(can(o())).toEqual(['feed']);
    f.hand('feed', 25, { color: 0x0000ff, type: 'PETG' });
    expect(o().text).toBe('PETG filament. The nozzle still holds 100 % old plastic: purge it.');
    f.extrude(100, 230);
    expect(o().text).toBe('PETG filament.');
  });
});
