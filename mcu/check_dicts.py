#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Klipper's MCU code in WebAssembly: each simulated board's data dictionary
# against the real board's (mcu/build.sh knows which):
# the same commands and responses (with their formats), enumerations and
# constants. Differences in what klippy can send or receive fail the check;
# expected differences are listed below with the reason.
#
# usage: check_dicts.py <real>.dict <sim>.dict
import json
import sys

# Constants that differ by design
EXPECTED_CONFIG = {
    # the simulated serial queue is a byte queue: the window is Klipper's
    # generic default either way
}


def load(path):
    return json.load(open(path))


def diff_sets(label, real, sim):
    bad = []
    for x in sorted(real - sim):
        bad.append("  %s missing: %s" % (label, x))
    for x in sorted(sim - real):
        bad.append("  %s extra:   %s" % (label, x))
    return bad


def check(real, sim):
    bad = []
    bad += diff_sets("command", set(real["commands"]), set(sim["commands"]))
    bad += diff_sets("response", set(real["responses"]), set(sim["responses"]))
    re_, se = real["enumerations"], sim["enumerations"]
    for name in sorted(set(re_) | set(se)):
        if name == "static_string_id":
            continue  # the shutdown messages' ids: compared as a set below
        if re_.get(name) != se.get(name):
            bad.append("  enumeration %s: real %s, sim %s"
                       % (name, re_.get(name), se.get(name)))
    rs = set(re_.get("static_string_id", {}))
    ss = set(se.get("static_string_id", {}))
    notes = ["  shutdown message only on the real board: %s" % m
             for m in sorted(rs - ss)]
    notes += ["  shutdown message only in the simulation: %s" % m
              for m in sorted(ss - rs)]
    for key in sorted(set(real["config"]) | set(sim["config"])):
        rv, sv = real["config"].get(key), sim["config"].get(key)
        if rv != sv and key not in EXPECTED_CONFIG:
            bad.append("  constant %s: real %r, sim %r" % (key, rv, sv))
    return bad, notes


def main():
    real, sim = sys.argv[1:3]
    bad, notes = check(load(real), load(sim))
    print("%s: %s" % (sim.rsplit('/', 1)[-1][:-5], "matches the real board"
                      if not bad else "%d differences" % len(bad)))
    for line in bad + notes:
        print(line)
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
