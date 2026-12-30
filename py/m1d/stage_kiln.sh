#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# The M1D on Kiln OS's shared code for several heads, for the seven emulated
# boards (mcu/test/heads.mjs m1d): stock Klipper as Kiln pins it, Kiln's
# patches and extras, this repository's T0 config (py/m1d/stock/) and
# Kiln's for T1 to T6 (docs/multihead/m1d). A try in the simulator: nothing
# here is a printer's config, or goes near a printer.
#
# usage: [KILN=<Kiln OS checkout>] py/m1d/stage_kiln.sh [OUT]
#   OUT: default build/m1d-kiln
# Needs what py/m1d/stage_firmware.sh needs. The Klipper revision comes from
# KILN's firmware/builds/klipper-mainline repository.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
SIM=$(cd "$HERE/../.." && pwd)
KILN=${KILN:-$HOME/workspace/kiln-c5-dl}
OUT=${1:-$SIM/build/m1d-kiln}
M1D=$KILN/docs/multihead/m1d
[ -f "$M1D/device.toml" ] || { echo "$KILN has no docs/multihead/m1d/device.toml" >&2; exit 1; }
REV=$(sed -n 's/^KLIPPER_VERSION *= *//p' "$KILN/buildroot/package/klipper/klipper.mk")
T=$(mktemp -d)
trap 'rm -rf "${T:?}"' EXIT
mkdir "$T/klipper" "$T/kiln"
git -C "$KILN/firmware/builds/klipper-mainline" archive "$REV" | tar x -C "$T/klipper"
for p in "$KILN"/buildroot/patches/shared/klipper/*.patch; do
    patch -s -p1 -d "$T/klipper" --no-backup-if-mismatch < "$p"
done
cp "$KILN"/klipper/common/extras/*.py "$M1D"/*.py "$T/klipper/klippy/extras/"
# (stage_firmware.sh builds what is committed)
g() { git -C "$T/klipper" -c user.name=kiln-sim -c user.email=kiln-sim@localhost -c commit.gpgsign=false "$@"; }
g init -q
g add -Af
g commit -qm "Klipper ${REV:0:9}, Kiln $(git -C "$KILN" rev-parse --short HEAD)"

cp "$HERE/stock/printer.cfg" "$M1D/m1d.cfg" "$KILN"/klipper/common/kiln-{tools,print,multihead}.cfg "$T/kiln/"
# T1 to T6 after the T0 config, the docks in Y's reach, and the emulated
# nozzle board's id (as py/m1d/stock/printer.cfg has the others')
sed -i '/^\[stepper_y\]/,/^$/s/^position_max: .*/position_max: 360/' "$T/kiln/printer.cfg"
printf '\n[include m1d.cfg]\n\n[save_variables]\nfilename: /home/sovol/printer_data/config/variables.cfg\n' >> "$T/kiln/printer.cfg"
sed -i 's/000000000004/edb9248a5f4b/' "$T/kiln/m1d.cfg"
"$HERE/stage_firmware.sh" "$T/klipper" "$OUT" "$T/kiln"
# how it does things (docs/multihead/m1d/device.toml), as an image has it
mkdir -p "$T/z/etc/kiln"
python3 - "$M1D/device.toml" > "$T/z/etc/kiln/device.json" <<'P'
import json, sys, tomllib
f = tomllib.load(open(sys.argv[1], 'rb'))['features']
print(json.dumps({'id': 'sovolm1d', 'features': {k: bool(v) for k, v in f.items()}, 'feature_params': {
    k: {n: p for n, p in v.items() if n != 'present'} for k, v in f.items() if isinstance(v, dict)}}))
P
(cd "$T/z" && zip -qr "$OUT/klippy.zip" etc)
echo "stock Klipper ${REV:0:9} with Kiln $(git -C "$KILN" rev-parse --short HEAD)" > "$OUT/BUILD.txt"
