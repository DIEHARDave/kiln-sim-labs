// docs/failure-modes.md against the tests it names and the faults the
// simulated printer has (src/emu/world.js).
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const rows = read('docs/failure-modes.md').split('\n')
  .filter((l) => /^\| /.test(l) && !/^\| What breaks/.test(l))
  .map((l) => l.split('|').slice(1, -1).map((c) => c.trim()));
// (heads.mjs has its tests as an object's keys, not a list)
const heads = [...read('mcu/test/heads.mjs').matchAll(/^  (?:async )?'?([a-z][a-z-]*)'?(?:\(t\)|: \{ fault)/gm)].map((m) => m[1]);
const parts = (file) => file === 'heads' ? heads : [...(/const PARTS = \[([^\]]*)\]/.exec(read(`mcu/test/${file}.mjs`))?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1]);

describe('the failure modes', () => {
  it('has rows of five cells', () => {
    expect(rows.length).toBeGreaterThan(20);
    for (const r of rows) expect(r.length, r[0]).toBe(5);
  });
  it('names tests that exist', () => {
    for (const [what, , , test] of rows) {
      if (test === 'none yet') continue;
      const [, file, part] = /^([\w-]+): (.+)$/.exec(test) ?? [];
      expect(fs.existsSync(path.join(root, `mcu/test/${file}.mjs`)), `${what}: ${test}`).toBe(true);
      if (!part.startsWith('(')) expect(parts(file), what).toContain(part);
    }
  });
  it('lists every fault test and every fault', () => {
    const tested = rows.map((r) => r[3]);
    for (const p of parts('faults')) expect(tested).toContain(`faults: ${p}`);
    for (const p of heads.filter((h) => /^(resume|cancel|heater|sensor|bed)/.test(h))) expect(tested).toContain(`heads: ${p}`);
    const faults = [.../faults\?: \{([^}]*)\}|\{\{([^}]*)\}\} \[o\.faults\]/.exec(read('src/emu/world.js')).slice(1).join('').matchAll(/(\w+)\?:/g)].map((m) => m[1]);
    expect(faults.length).toBeGreaterThan(5);
    for (const f of faults) expect(rows.some((r) => r[4].includes(`\`${f}\``)), f).toBe(true);
  });
});
