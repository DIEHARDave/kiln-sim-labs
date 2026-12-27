// HelixScreen's files for the site build: only the ones helix/SHA256SUMS
// lists, each checked. They come from a release's downloads (helix/RELEASE),
// which can be replaced without a commit: a file that isn't the one listed
// stops the build.
//
// Copyright (C) 2026  Hunter Laux
// This file may be distributed under the terms of the GNU GPLv3 license.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Copy public/helix/ to `to`, checked; nothing when it wasn't downloaded */
export function copyHelix(root: string, to: string): void {
  const from = path.join(root, 'public/helix');
  if (!fs.existsSync(path.join(from, 'helix-screen.wasm'))) return;
  const listed = fs.readFileSync(path.join(root, 'helix/SHA256SUMS'), 'utf8').split('\n').filter(Boolean).map((l) => {
    const m = /^([0-9a-f]{64}) [ *]([\w.-]+)$/.exec(l);
    if (!m) throw new Error(`helix/SHA256SUMS: ${l}`);
    return { sum: m[1], name: m[2] };
  });
  fs.mkdirSync(to, { recursive: true });
  for (const { sum, name } of listed) {
    const data = fs.readFileSync(path.join(from, name));
    const got = createHash('sha256').update(data).digest('hex');
    if (got !== sum) throw new Error(`public/helix/${name}: sha256 ${got}, helix/SHA256SUMS has ${sum}`);
    fs.writeFileSync(path.join(to, name), data);
  }
}
