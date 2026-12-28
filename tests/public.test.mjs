import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { copyPublic } from '../vite.public.js';

describe('an ordinary build', () => {
  it("leaves the M1D owner's files out, and takes the rest of public/", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-sim-'));
    for (const f of ['m1d/klippy.zip', 'helix/m1d/helix.wasm', 'fw/main.bin']) {
      fs.mkdirSync(path.join(dir, 'public', path.dirname(f)), { recursive: true });
      fs.writeFileSync(path.join(dir, 'public', f), 'x');
    }
    copyPublic(path.join(dir, 'public'), path.join(dir, 'dist'));
    expect(fs.existsSync(path.join(dir, 'dist/m1d'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'dist/helix/m1d/helix.wasm'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'dist/fw/main.bin'))).toBe(true);
    fs.rmSync(dir, { recursive: true });
  });
});
