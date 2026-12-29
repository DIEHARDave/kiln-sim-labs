import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { escapeHtml, safeGcodeName } from '../src/gcodename.js';

const ROOT = path.resolve(import.meta.dirname, '..');

describe('a G-code name from a Moonraker client', () => {
  it('stays below the G-code folder', () => {
    for (const ok of ['cube.gcode', 'parts/lid 2.GCODE', 'a.b/c.g', '..a/b..gco']) expect(safeGcodeName(ok), ok).toBe(true);
    for (const bad of ['../config/printer.cfg', 'p///../../config/x.gcode', '../x.gcode', 'a/../../x.gcode', './x.gcode',
                       '/x.gcode', 'a//x.gcode', 'x.cfg', '', 'a\\..\\x.gcode', 'x\0.gcode']) expect(safeGcodeName(bad), bad).toBe(false);
  });
});

it('a state word is text, not HTML', () => {
  expect(escapeHtml('<img src=x onerror="a()">')).toBe('&#60;img src=x onerror=&#34;a()&#34;&#62;');
  expect(escapeHtml('ready')).toBe('ready');
});

describe('the committed bundles', () => {
  // python3 reads the zips: Node has no unzip of its own
  it.each(['src/kiln/klippy.zip', 'src/kiln/klippy-ad5x.zip', 'src/kiln/klippy-flsun.zip', 'src/m1d/klippy.zip'])('%s has the Python of py/', (zip) => {
    const out = execFileSync('python3', ['-c', `
import hashlib, json, sys, zipfile
z = zipfile.ZipFile(sys.argv[1])
print(json.dumps({n.split('/')[-1]: hashlib.sha256(z.read(n)).hexdigest()
                  for n in z.namelist() if n.startswith('home/pyodide/') and n.endswith('.py')}))`, path.join(ROOT, zip)]);
    const inside = JSON.parse(out.toString());
    expect(Object.keys(inside)).toContain('kiln_lockstep.py');
    for (const [name, sum] of Object.entries(inside)) {
      const here = createHash('sha256').update(fs.readFileSync([path.join(ROOT, 'py', name), path.join(ROOT, 'py/m1d/pyodide', name)].find((f) => fs.existsSync(f)))).digest('hex');
      expect(sum, `${name}: rebuild with py/stage_kiln.sh, stage_ad5x.sh, stage_flsun.sh or m1d/stage_m1d.sh`).toBe(here);
    }
  });
});
