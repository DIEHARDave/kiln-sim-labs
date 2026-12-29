// public/ in an ordinary build (dist/), without what may not be published:
// public/m1d/ can be Sovol's klippy and config from its owner's own printer
// (py/m1d/stage_m1d.sh BACKUP). The dev server has it all. (kilnos.org's
// build takes nothing of public/ by itself: vite.site.config.ts.)
//
// This file may be distributed under the terms of the GNU GPLv3 license.

import fs from 'node:fs';
import path from 'node:path';

const PRIVATE = ['m1d'];

/** @param {string} from  @param {string} to */
export function copyPublic(from, to) {
  if (!fs.existsSync(from)) return;
  for (const name of fs.readdirSync(from)) {
    if (PRIVATE.includes(name)) continue;
    fs.cpSync(path.join(from, name), path.join(to, name), { recursive: true, dereference: true });
  }
}

/** @returns {import('vite').Plugin} */
export function publicFiles() {
  let from = '', to = '';
  return {
    name: 'kiln-sim-public',
    apply: 'build',
    config: () => ({ build: { copyPublicDir: false } }),
    configResolved(c) { from = c.publicDir; to = path.resolve(c.root, c.build.outDir); },
    writeBundle() { copyPublic(from, to); },
  };
}
