#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Kiln OS's klippy, as its Creator 5 image has it: the host Klipper
# revision its Buildroot package pins (buildroot/package/klipper/
# klipper.mk), Kiln's host patches on it in order (buildroot/patches/
# shared/klipper/, then creator5/klipper/), and Kiln's extras
# (klipper/common/extras, klipper/creator5/extras). Into
# build/klippy-kiln/klippy/, for py/stage.sh.
#
# usage: [KILN=<Kiln OS checkout>] [PRINTER=creator5|ad5x|flsun] py/kiln_klippy.sh
#   (flsun: no release has the FLSun printers yet, so what Kiln has for all)
#   KILN defaults to ~/workspace/kiln-c5-dl; the Klipper revision comes
#   from its firmware/builds/klipper-mainline repository (git archive).
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
KILN=${KILN:-$HOME/workspace/kiln-c5-dl}
REPO=$KILN/firmware/builds/klipper-mainline
REV=$(sed -n 's/^KLIPPER_VERSION *= *//p' "$KILN/buildroot/package/klipper/klipper.mk")
PRINTER=${PRINTER:-creator5}
T=$HERE/../build/klippy-kiln
[ "$PRINTER" = creator5 ] || T=$T-$PRINTER
shopt -s nullglob # a printer without patches of its own
rm -rf "${T:?}"
mkdir -p "$T"
git -C "$REPO" archive "$REV" klippy | tar -x -C "$T"
for p in "$KILN"/buildroot/patches/shared/klipper/*.patch "$KILN"/buildroot/patches/"$PRINTER"/klipper/*.patch; do
    # the patches touch klippy/ only (as the image applies them)
    patch -s -p1 -d "$T" --no-backup-if-mismatch < "$p"
done
cp "$KILN"/klipper/common/extras/*.py "$T/klippy/extras/"
for f in "$KILN"/klipper/"$PRINTER"/extras/*.py; do cp "$f" "$T/klippy/extras/"; done
echo "Klipper ${REV:0:9} + $(ls "$KILN"/buildroot/patches/shared/klipper/*.patch "$KILN"/buildroot/patches/"$PRINTER"/klipper/*.patch | wc -l) Kiln patches (Kiln $(git -C "$KILN" rev-parse --short HEAD)), the $PRINTER extras" > "$T/BUILD.txt"
cat "$T/BUILD.txt"
