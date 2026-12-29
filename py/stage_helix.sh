#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# HelixScreen for the page (src/helix/): the WebAssembly build of Kiln's
# HelixScreen for one printer (helix/build.sh) and its runtime files
# (wasm/pack_assets.py), into public/helix/, served at <base>helix/ and
# fetched only when the page shows the screen. The AD5X's files end in -ad5x,
# next to the Creator 5's. Kiln's settings for the printer (the image's
# /usr/share/ad5x/helixscreen-settings.json) go in as they are;
# src/helix/helixscreen.ts adjusts them for the page at load time. The M1D
# has HelixScreen as it comes, without Kiln's settings: helix/settings-m1d.json names the printer.
#
# usage: [PRINTER=creator5|ad5x|m1d] [HELIX=<helix-wasm tree>] [KILN=<Kiln OS checkout>] py/stage_helix.sh
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
SIM=$(cd "$HERE/.." && pwd)
PRINTER=${PRINTER:-creator5}
case $PRINTER in
creator5) S= tree=helix-src ;;
ad5x) S=-ad5x tree=helix-ad5x ;;
m1d) S=-m1d tree=helix-m1d ;;
*) echo "PRINTER is creator5, ad5x or m1d" >&2; exit 2 ;;
esac
HELIX=${HELIX:-$SIM/build/$tree}
KILN=${KILN:-$HOME/workspace/kiln-c5-dl}
OUT=$SIM/public/helix
B=$HELIX/build/wasm
mkdir -p "$OUT"
cp "$B/helix-screen$S.mjs" "$B/helix-screen$S.wasm" "$OUT/"
# The compiler leaves the source paths in it, the builder's home with them: x'ed
# out, the same length (the code after it stays where it is)
LC_ALL=C sed -i "s#$HOME/#$(printf %s "$HOME" | sed 's/[^/]/x/g')/#g" "$OUT/helix-screen$S.wasm" "$OUT/helix-screen$S.mjs"
T=$(mktemp -d)
python3 "$HELIX/wasm/pack_assets.py" "$HELIX" "$T"
for e in bin json; do cp "$T/helix-assets.$e" "$OUT/helix-assets$S.$e"; done
rm -r "${T:?}"
# Kiln's settings at the revision helix/SOURCES names (public)
. "$SIM/helix/SOURCES"
if [ "$PRINTER" = m1d ]; then cp "$SIM/helix/settings-m1d.json" "$OUT/settings$S.json"
else git -C "$KILN" show "$KILN_REV:buildroot/board/$PRINTER/rootfs-overlay/usr/share/ad5x/helixscreen-settings.json" > "$OUT/settings$S.json"
fi
{
  if [ "$PRINTER" = m1d ]; then
    echo "HelixScreen $HELIX_VERSION_M1D ($HELIX_REPO)"
    echo "+ kiln-sim helix/patches, patches/m1d at $(git -C "$SIM" rev-parse --short HEAD)$(git -C "$SIM" diff --quiet -- helix || echo +local)"
  elif [ -f "$HELIX/.kiln-sim-patched" ]; then
    # helix/build.sh's tree: the public sources
    echo "HelixScreen $HELIX_VERSION ($HELIX_REPO)"
    echo "+ Kiln OS helixscreen patches (shared, $PRINTER) at $KILN_REV ($KILN_REPO)"
    echo "+ kiln-sim helix/patches at $(git -C "$SIM" rev-parse --short HEAD)$(git -C "$SIM" diff --quiet -- helix || echo +local)"
  else
    echo "HelixScreen: local tree $HELIX at $(git -C "$HELIX" rev-parse --short HEAD)$(git -C "$HELIX" diff --quiet || echo +local)"
  fi
  [ "$PRINTER" = m1d ] || echo "Kiln settings: $KILN_REV"
  echo "emsdk: $(cat "$SIM/helix/EMSDK_VERSION")"
} > "$OUT/BUILD$S.txt"
du -sh "$OUT"/*
