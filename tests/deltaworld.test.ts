// The FLSuns on Klipper's MCU code (src/emu/deltaworld.js): the pins and
// geometry the board layer is given, against the configs klippy runs.
//
// This file may be distributed under the terms of the GNU GPLv3 license.
import { describe, expect, it } from 'vitest';
import { DELTAS, spec } from '../src/emu/deltaworld.js';
import t1Config from '../py/config/t1-stage-b.cfg?raw';
import v400Config from '../py/config/v400-stage-b.cfg?raw';

function readConfig(text: string): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  let section = '';
  for (const line of text.split('\n')) {
    const s = /^\[(.+)\]/.exec(line);
    if (s) out[(section = s[1])] = {};
    const o = /^(\w+)\s*[:=]\s*([^#]+)/.exec(line);
    if (o && section) out[section][o[1].toLowerCase()] = o[2].trim();
  }
  return out;
}
const bare = (p: string) => p.replace(/[!^~]/g, '');
const SECTIONS = ['stepper_a', 'stepper_b', 'stepper_c', 'extruder'];

describe.each([['flsunt1', t1Config], ['flsunv400', v400Config]] as const)('%s', (id, text) => {
  const c = readConfig(text);
  const d = DELTAS[id];

  it('has its motors, drivers and switches on the pins of its config', () => {
    SECTIONS.forEach((s, i) => {
      const a = d.axes[i];
      expect([a.step, a.dir, a.enable]).toEqual([c[s].step_pin, c[s].dir_pin, c[s].enable_pin].map(bare));
      expect(a.up, `${s}'s direction`).toBe(c[s].dir_pin.startsWith('!') ? 0 : 1);
      const spi = c[`tmc5160 ${s}`], uart = c[`tmc2209 ${s}`];
      expect(d.driver).toBe(spi ? 0 : 1);
      expect(a.bus).toEqual(spi ? [spi.cs_pin, spi.spi_software_sclk_pin, spi.spi_software_mosi_pin, spi.spi_software_miso_pin] : [uart.uart_pin]);
      if (i < 3) expect(d.endstops[i]).toBe(bare(c[s].endstop_pin));
    });
    expect(d.probe).toBe(bare(c.probe.pin));
  });

  it('has its heaters and thermistors there too', () => {
    for (const [h, s] of [[d.hotend, c.extruder], [d.bed, c.heater_bed]] as const) {
      expect([h.heater, h.sensor]).toEqual([bare(s.heater_pin), bare(s.sensor_pin)]);
      expect(h.pullup).toBe(Number(s.pullup_resistor ?? 4700));
    }
  });

  it("probes at its config's z_offset", () => {
    expect(d.probeZ).toBeCloseTo(Number(c.probe.z_offset), 6);
  });

  it('hands sim_delta.c every number, none missing', () => {
    const s = spec(d);
    expect(s).toHaveLength(8 + 4 * 9 + 3 + 1 + 1);
    expect(s.every(Number.isFinite)).toBe(true);
  });
});
