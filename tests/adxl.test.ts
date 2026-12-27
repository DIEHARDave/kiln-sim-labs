import { describe, expect, it } from 'vitest';
import { AdxlFeed, ADXL_PATH, chipOn } from '../src/emu/adxlfeed';
import { adxlSetup, loadPeripherals, peripheralsConfig } from '../src/peripherals';
import { carriages } from '../src/sim/delta';
import { FLSUN_V400 } from '../src/sim/profiles';

describe('the V400\'s accelerometer', () => {
  it('is in the config when it is plugged in, on the V400 only', () => {
    const s = loadPeripherals('flsunv400');
    expect(s.adxl).toBe(false);
    expect(peripheralsConfig(s, 'flsunv400', false)).toBe('');
    s.adxl = true;
    const cfg = peripheralsConfig(s, 'flsunv400', false);
    expect(cfg).toContain(`[mcu adxl345Mcu]\nserial: ${ADXL_PATH}\n`);
    expect(cfg).toContain('[resonance_tester]');
    // emulated: Kiln OS sets it up
    expect(peripheralsConfig(s, 'flsunv400', true, true)).toBe('');
    expect(adxlSetup(s, 'flsunt1')).toBe(false);
    expect(peripheralsConfig(s, 'flsunt1', false)).toBe('');
    // with the level switch unplugged (Kiln OS's config): both
    s.probe = false;
    expect(peripheralsConfig(s, 'flsunv400', true)).toMatch(/\[gcode_macro _KILN_PROBE\][^]*\[adxl345\]/);
  });

  it('feels the effector\'s acceleration and gravity, in the chip\'s units', () => {
    const delta = FLSUN_V400.delta!;
    let t = 0, x = 0;
    const got: number[][] = [];
    const feed = new AdxlFeed({ motorAngles: () => carriages(delta, [x, 0, 50]), parkTime: () => t * 1e9 },
      { setAccel: (...a) => { got.push(a); } }, delta);
    // 5 m/s^2 along X, a step of the boards at a time
    for (let i = 0; i < 20; i++) {
      t = 1 + i * 0.002;
      x = 0.5 * 5000 * (i * 0.002) ** 2;
      feed.update();
    }
    const [ax, ay, az] = got[got.length - 1];
    expect(ax * 0.003774 * 9.80665).toBeCloseTo(5, 1);
    expect(Math.abs(ay)).toBeLessThanOrEqual(1);
    expect(az).toBe(256); // 1 g at 3.9 mg
  });

  it('gets an axis when it changes, and again when the board had no room for it', () => {
    const got: number[][] = [];
    let room = true;
    const chip = chipOn({ setValue: (u, i, v) => { if (room) got.push([u, i, v]); return room; } });
    chip.setAccel(0, 0, 256); // the board's own start
    expect(got).toEqual([]);
    chip.setAccel(5, 0, 256);
    chip.setAccel(5, 0, 256);
    expect(got).toEqual([[0, 0, 5]]);
    room = false;
    chip.setAccel(5, -3, 256);
    room = true;
    chip.setAccel(5, -3, 256);
    expect(got).toEqual([[0, 0, 5], [0, 1, -3]]);
  });
});
