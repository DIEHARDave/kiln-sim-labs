import { describe, expect, it } from 'vitest';
import { AD5XWorld } from '../src/emu/ad5xklipper.js';
import { EV_GPIO_LEVEL, EV_PWM, WasmBoard } from '../src/emu/wasmboard.js';

const PIN = (name: string) => (name.charCodeAt(1) - 65) * 16 + Number(name.slice(2));

// A board that runs nothing: the test says which outputs change
async function board() {
  let events: [number, number, number][] = [], ticks = 0;
  const factory = async () => {
    const heap = new Float64Array(3 * 8192);
    ticks = 0;
    events = [];
    return {
      HEAPF64: heap, HEAPU8: new Uint8Array(heap.buffer),
      _malloc: () => 0, _wasm_main: () => {}, _wasm_now: () => ticks, _wasm_set_input: () => {}, _wasm_set_adc: () => {},
      _wasm_events: () => { const n = events.length; events.flat().forEach((v, i) => { heap[i] = v; }); events = []; return n; },
    };
  };
  const b = await WasmBoard.create({ factory, dict: { config: { CLOCK_FREQ: 1000 } } });
  return { b, at: (t: number) => { ticks = t; }, out: (t: number, pin: string, v: number) => events.push([t, PIN(pin), v]) };
}

describe('the printer around a board that starts or resets', () => {
  it('turns every AD5X motor by its direction pin\'s level, low until the board says otherwise', () => {
    const quiet = { readEvents: () => [], parkTime: () => 0, setInput: () => true, setAnalog: () => true };
    const w = new AD5XWorld({ main: quiet, eboard: quiet, ifs: quiet } as any);
    // dir pins without "!" (up: 1) turn back at low, those with it forward
    const signs = Object.fromEntries(Object.entries(w.motors).map(([n, m]: any) => [n, m.sign]));
    expect(signs).toEqual({ a: -1, b: -1, z: -1, e: 1, feeder: 1, selector: 1 });
  });

  it('lets a board\'s outputs go at its reset, once, after what came before it', async () => {
    const { b, at, out } = await board();
    out(100, 'PA8', 1); // a heater on
    out(200, 'PB7', 1); // on, and off again before the reset
    out(300, 'PB7', 0);
    expect(b.readEvents().length).toBe(3);
    out(400, 'PB12', 1); // a direction pin, not read yet
    out(450, 'PC1', 0x80000000 + 77); // a PWM
    at(500);
    b.reset();
    await b.resetting;
    expect(b.readEvents()).toEqual([
      [0.4, EV_GPIO_LEVEL, 1, 12, 1],
      [0.45, EV_PWM, 2, 1, 77],
      [0.5, EV_GPIO_LEVEL, 0, 8, 0],
      [0.5, EV_GPIO_LEVEL, 1, 12, 0],
      [0.5, EV_PWM, 2, 1, 0],
    ]);
    at(0);
    b.reset();
    await b.resetting;
    expect(b.readEvents()).toEqual([]);
  });
});
