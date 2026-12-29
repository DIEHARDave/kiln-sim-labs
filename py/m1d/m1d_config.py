#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# The M1D's config as the simulator takes it (py/m1d/stage_m1d.sh), in
# place: the printer's own files, less what isn't there with them
#  - an [include] of a file left out (an add-on's) is commented out
#  - what the add-ons saved goes from saved_variables.cfg: their names are
#    their config files' (lanetag_klipper.cfg: lanetag_...)
#
# usage: m1d_config.py <config dir>
import os, re, sys

d = sys.argv[1]
gone = set()
for name in sorted(os.listdir(d)):
    p = os.path.join(d, name)
    if not name.endswith('.cfg') or name == 'saved_variables.cfg':
        continue
    with open(p, encoding='utf-8') as f:
        lines = f.read().split('\n')
    for i, line in enumerate(lines):
        m = re.match(r'\[include ([^*\]]+)\]', line)
        if m and not os.path.exists(os.path.join(d, m.group(1))):
            lines[i] = '# (not in the simulator) ' + line
            gone.add(os.path.basename(m.group(1)).split('.')[0].split('_')[0])
            print("%s: without %s" % (name, m.group(1)))
    with open(p, 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines))
p = os.path.join(d, 'saved_variables.cfg')
if os.path.exists(p) and gone:
    with open(p, encoding='utf-8') as f:
        lines = f.read().split('\n')
    with open(p, 'w', encoding='utf-8') as f:
        f.write('\n'.join(l for l in lines if l.split('_')[0] not in gone))
