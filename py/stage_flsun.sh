#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# The FLSun T1 and V400 for the WebAssembly boards (mcu/): Kiln's klippy
# (py/kiln_klippy.sh's Klipper with what Kiln has for every printer), as one
# zip that unpacks at / in Pyodide (src/kiln/klippy-flsun.zip). No Kiln OS
# release has these printers yet, so their configs are this repository's
# (py/config/t1-stage-b.cfg, v400-stage-b.cfg: FLSun's stock pins and
# limits), which the page puts in place itself (src/emu/klipperprinters.ts).
#
# usage: [KILN=<Kiln OS checkout>] [OUT=file.zip] py/stage_flsun.sh
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
SIM=$(cd "$HERE/.." && pwd)
OUT=${OUT:-$SIM/src/kiln/klippy-flsun.zip}
PRINTER=flsun "$HERE/kiln_klippy.sh"
KLIPPY=$SIM/build/klippy-kiln-flsun/klippy
CHELPER_OUT=$SIM/build/klippy-kiln-flsun "$HERE/build_chelper.sh" "$KLIPPY"

T=$(mktemp -d)
trap 'rm -rf "${T:?}"' EXIT
mkdir -p "$T/klippy" "$T/home/pyodide"
(cd "$KLIPPY" && find . -name __pycache__ -prune -o \( -name '*.py' -o -name '*.cfg' \) -print | cpio -pdm --quiet "$T/klippy")
cp "$SIM/build/klippy-kiln-flsun/c_helper.so" "$T/klippy/chelper/"
cp "$HERE/greenlet.py" "$HERE/kiln_lockstep.py" "$HERE/kiln_shims.py" "$T/home/pyodide/"
D=$T/home/klipper/printer_data
mkdir -p "$D/config" "$D/gcodes" "$D/logs"
mkdir -p "$(dirname "$OUT")"
rm -f "$OUT"
(cd "$T" && zip -qr "$OUT" .)
ls -la "$OUT"
