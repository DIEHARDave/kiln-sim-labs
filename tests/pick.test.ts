import { describe, expect, it } from 'vitest';
import { needsPick, printerLink } from '../src/start/pick';

describe('pick your printer', () => {
  it('asks only when the address names no printer or engine', () => {
    expect(needsPick('')).toBe(true);
    expect(needsPick('?xmas=0&debug')).toBe(true);
    expect(needsPick('?printer=ad5x')).toBe(false);
    expect(needsPick('?engine=sim')).toBe(false);
  });
  it('links each printer, the rest of the address kept, and never asks again', () => {
    expect(printerLink('?xmas=0', 'ad5x', true)).toBe('?xmas=0&printer=ad5x');
    expect(printerLink('', 'creator5pro', false)).toBe('?printer=creator5pro&engine=sim');
    for (const k of [true, false]) expect(needsPick(printerLink('', 'creator5pro', k))).toBe(false);
  });
});
