# SPDX-License-Identifier: GPL-3.0-or-later
# The simulated Creator 5's X and Y motors' own ripple (src/emu/c5ripple.js),
# from the corrections Kiln OS ships (creator5.cfg default_ripple_2 to _8,
# measured on the tested printer): a motor's ripple is what its correction
# cancels. No two motors are alike, so each term is made 15 % larger with a
# little added, and the 1x that Kiln ships no correction for gets 3 mrad: a
# calibration has something to find.
#
# usage: python3 py/c5_ripple.py <Kiln's klipper/creator5/creator5.cfg> <out>
#
# Copyright (C) 2026  Hunter Laux
import math
import random
import re
import sys

SRC, OUT = sys.argv[1:3]
HZ = 50 / 40.318    # electrical Hz per mm/s of the motor
rnd = random.Random(5)
text = open(SRC).read()
motors = []
for name in ('stepper_x', 'stepper_y'):
    body = re.search(r'^\[creator5_motor %s\]\n(.*?)(?=^\[)' % name, text, re.S | re.M).group(1)
    # Y's dir pin is inverted: Kiln swaps forward and reverse for the board
    inverted = re.search(r'^\[%s\]\n(?:.*\n)*?dir_pin: *(!?)' % name, text, re.M).group(1) == '!'
    out = []
    for k in range(1, 9):
        lines = re.search(r'^default_ripple_%d:\n((?:  .*\n)+)' % k, body, re.M)
        knots = [[float(v) for v in re.split(r'[:,/]', ln)] for ln in
                 (lines.group(1).splitlines() if lines else ['15: 0, 0 / 0, 0', '200: 0, 0 / 0, 0'])]
        for d in (0, 1):        # the board's forward, reverse
            col = 1 + 2 * (d ^ inverted)
            size, a = (3. if k == 1 else .6), rnd.uniform(0, 2 * math.pi)
            for i, kn in enumerate(knots):
                out.append([k, d, i, round(kn[0] * HZ),
                            round(-1.15 * kn[col] + size * math.cos(a), 2),
                            round(-1.15 * kn[col + 1] + size * math.sin(a), 2)])
    motors.append(out)
with open(OUT, 'w') as f:
    f.write('// SPDX-License-Identifier: GPL-3.0-or-later\n'
            '// Written by py/c5_ripple.py from Kiln OS\'s creator5.cfg: the X and Y motors\' own\n'
            '// ripple, per motor [harmonic, direction (0 the board\'s forward), knot, electrical\n'
            '// Hz, cos, sin (mrad electrical)]\n'
            'export const RIPPLE = [\n' + ',\n'.join('  [' + ', '.join(
                str(r).replace(' ', '') for r in m) + ']' for m in motors) + ',\n];\n')
