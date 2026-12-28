// SPDX-License-Identifier: GPL-3.0-or-later
// The panel for a toolhead in somebody's hand (src/view/hands.ts)
import { describe, expect, it } from 'vitest';
import { offer } from '../src/view/hands';

const s = { inHand: [], nozzleOut: [], dirty: [0, 0, 0, 0], temps: [25, 25, 25, 25], note: '' };
const can = (o: ReturnType<typeof offer>) => o.actions.map(([a]) => a);

describe('hands on a toolhead', () => {
  it('in its dock: it can be taken off', () => {
    expect(can(offer(s, 1, -1))).toEqual(['take']);
    expect(offer(s, 1, -1).text).toBe('T1 is in its dock. The nozzle is clean.');
  });
  it('on the carriage: hands off', () => expect(can(offer(s, 1, 1))).toEqual([]));
  it('in the hand: wiped when dirty, the nozzle out, back', () => {
    const h = { ...s, inHand: [1], dirty: [0, 0.15, 0, 0], temps: [25, 219.6, 25, 25] };
    expect(can(offer(h, 1, -1))).toEqual(['wipe', 'out', 'back']);
    expect(offer(h, 1, -1).text).toBe('T1 is in your hand, nozzle 220 °C. Plastic sticks to the nozzle.');
    expect(can(offer({ ...h, dirty: [0, 0, 0, 0] }, 1, -1))).toEqual(['out', 'back']);
    expect(can(offer({ ...h, nozzleOut: [1] }, 1, -1))).toEqual(['in', 'back']);
  });
});
