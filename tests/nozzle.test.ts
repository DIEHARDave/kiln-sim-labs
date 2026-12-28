import { describe, expect, it } from 'vitest';
import { NOZZLE_SIZES, nozzleConfig, nozzleSize } from '../src/emu/nozzle.js';

describe('nozzle size', () => {
  it('takes the sizes Kiln OS offers', () => {
    for (const s of NOZZLE_SIZES) expect(nozzleSize(String(s))).toBe(s);
    expect(nozzleSize('0.60')).toBe(0.6);
  });
  it('is the config\'s own for anything else', () => {
    for (const v of [null, '', '0', '0.5', '-0.4', 'big', '0.6\n[mcu]']) expect(nozzleSize(v)).toBeNull();
  });
  it('writes nozzle.cfg, only for those sizes', () => {
    expect(nozzleConfig(0.6)).toBe('[extruder]\nnozzle_diameter: 0.6\n');
    expect(() => nozzleConfig(0.5)).toThrow(/0\.6/);
  });
});
