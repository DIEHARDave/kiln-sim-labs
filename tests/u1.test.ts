import { describe, expect, it } from 'vitest';
import { SimPrinter } from '../src/sim/printer';
import { PROFILES } from '../src/sim/profiles';
import { SimMoonraker } from '../src/sim/moonraker';
import { loadPeripherals, u1Setup, u1SpoolColors, u1TagImage, U1_TAGS } from '../src/peripherals';

const u1 = PROFILES.find((p) => p.id === 'u1')!;

function run(p: SimPrinter, seconds: number, dt = 0.05) {
  for (let t = 0; t < seconds; t += dt) p.tick(dt);
}

describe('Snapmaker U1 tool changer', () => {
  it('refuses a tool change before X and Y are homed', () => {
    const p = new SimPrinter(u1);
    p.runScript('T1');
    run(p, 1);
    expect(p.activeTool).toBe(0);
    expect(p.console.some((l) => l.type === 'error' && /home X and Y first/.test(l.message))).toBe(true);
  });

  it('parks the held tool, picks the new one from its dock and goes back', () => {
    const p = new SimPrinter(u1);
    p.runScript('G28');
    run(p, 40);
    p.runScript('G1 X100 Y100 F6000');
    run(p, 5);
    p.runScript('T2');
    // on the way: the head passes T0's dock (35, 332.2) and T2's (170.2, 332.2)
    const seen = new Set<string>();
    for (let t = 0; t < 30; t += 0.05) {
      p.tick(0.05);
      const pos = p.livePosition();
      for (const [i, d] of u1.toolChanger!.docks.entries())
        if (Math.abs(pos[0] - d[0]) < 0.5 && Math.abs(pos[1] - d[1]) < 0.5) seen.add(`dock${i}:T${p.activeTool}`);
    }
    expect(seen.has('dock0:T0') || seen.has('dock0:T-1')).toBe(true);
    expect([...seen].some((s) => s.startsWith('dock2:'))).toBe(true);
    expect(seen.has('dock1:T-1')).toBe(false);
    expect(p.activeTool).toBe(2);
    const pos = p.livePosition();
    expect(pos[0]).toBeCloseTo(100, 3);
    expect(pos[1]).toBeCloseTo(100, 3);
  });

  it('has a hotend a tool, under Klipper names', () => {
    const p = new SimPrinter(u1);
    expect(p.tools.length).toBe(4);
    p.runScript('M104 T3 S200\nSET_HEATER_TEMPERATURE HEATER=extruder1 TARGET=150');
    run(p, 1);
    expect(p.tools[3].target).toBe(200);
    expect(p.tools[1].target).toBe(150);
    expect(p.tools[0].target).toBe(0);
    const s = new SimMoonraker(p).status();
    expect(s.extruder3.target).toBe(200);
    expect(s.extruder1.target).toBe(150);
    expect(s.toolhead.extruder).toBe('extruder');
  });
});

describe('Snapmaker U1 peripherals', () => {
  it('starts with four loaded spools, the plate on, no cover, and tags its list has', () => {
    const s = loadPeripherals('u1');
    expect(s.u1Lanes).toEqual(['loaded', 'loaded', 'loaded', 'loaded']);
    expect([s.plate, s.hat]).toEqual([true, false]);
    for (const t of s.u1Tags) if (t !== null) expect(U1_TAGS.map((x) => x.id)).toContain(t);
    expect(u1Setup(s, 'u1')!.tags.map((t) => t?.kind ?? null)).toEqual(['ntag', null, null, 'ntag']);
    expect(u1Setup(s, 'flsunt1')).toBeUndefined();
  });

  it('a lane without a spool has no tag and no color', () => {
    const s = loadPeripherals('u1');
    s.u1Lanes[3] = 'out';
    expect(u1TagImage(s, 3)).toBeNull();
    expect(u1SpoolColors(s)[3]).toBeNull();
    expect(u1SpoolColors(s)[0]).toBe(0x1a1a1a);
  });

  it('makes a factory MIFARE Classic 1K, one UID a lane', () => {
    const s = loadPeripherals('u1');
    s.u1Tags = ['m1-other', 'm1-other', null, null];
    const [a, b] = [u1TagImage(s, 0)!, u1TagImage(s, 1)!];
    expect(a.kind).toBe('m1');
    expect(a.memory.length).toBe(1024);
    expect(a.memory[4]).toBe(a.uid[0] ^ a.uid[1] ^ a.uid[2] ^ a.uid[3]); // BCC
    expect(Array.from(a.memory.slice(48, 54))).toEqual(Array(6).fill(0xff)); // sector 0's key A
    expect(a.uid).not.toEqual(b.uid);
  });

  it('takes a dump of a tag from a file', () => {
    const s = loadPeripherals('u1');
    const dump = new Uint8Array(1024).map((_, i) => i & 0xff);
    s.u1Tags[2] = 'dump';
    expect(u1TagImage(s, 2)).toBeNull(); // no file yet
    s.u1Dumps[2] = btoa(String.fromCharCode(...dump));
    expect(u1TagImage(s, 2)).toMatchObject({ kind: 'm1', uid: [0, 1, 2, 3] });
    expect(u1TagImage(s, 2)!.memory).toEqual(dump);
  });
});
