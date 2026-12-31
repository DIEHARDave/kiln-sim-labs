#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Everything of Kiln OS in the simulator, from one release of it:
#
#   src/kiln/        klippy with Kiln's patches, extras and configs, for the
#                    Creator 5, the AD5X and the FLSun printers
#   src/mcu/wasm/    the boards' Klipper firmware
#   src/motor/wasm/  the motor control's simulation
#   helix/SOURCES    the HelixScreen version Kiln pins (kiln/helix.sh builds it)
#
# and writes kiln/RELEASE. What isn't in a Kiln OS release stays as it is: the
# Sovol M1D's files, and the FLSun printers' two boards (adxl, flsun-main).
#
# usage: kiln/update.sh REF [DIR]    REF a tag (or commit) of Kiln OS; DIR its
#                                    checkout (default build/kiln-os)
# Needs: git, python3, gcc, make, zip, cpio, docker (chelper: the Emscripten
# Pyodide is built with) and emcc at the version in helix/EMSDK_VERSION.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
SIM=$(cd "$HERE/.." && pwd)
REF=${1:?usage: kiln/update.sh REF [DIR]}
KILN=${2:-$SIM/build/kiln-os}
mkdir -p "$KILN"
KILN=$(cd "$KILN" && pwd)
want=$(cat "$SIM/helix/EMSDK_VERSION")
have=$(emcc --version | sed -n '1s/.*) \([0-9.]*\) .*/\1/p')
[ "$have" = "$want" ] || { echo "emcc is ${have:-missing}, helix/EMSDK_VERSION says $want" >&2; exit 1; }

step() { echo "== $*"; }
step "Kiln OS $REF"
export KILN_REPO=${KILN_REPO:-https://github.com/kilnos-labs/kiln-os.git}
REV=$("$HERE/tree.sh" "$REF" "$KILN")
[ -f "$KILN/klipper/mcu-dicts/FLASHED_CREATOR5" ] ||
	{ echo "Kiln OS $REF has no Creator 5 board firmware (klipper/mcu-dicts/FLASHED_CREATOR5): too old for this script" >&2; exit 1; }
export KILN
step "klippy: Creator 5"; "$SIM/py/stage_kiln.sh"
step "klippy: AD5X"; "$SIM/py/stage_ad5x.sh"
step "klippy: FLSun"; "$SIM/py/stage_flsun.sh"
step "boards"; "$SIM/mcu/build.sh" main eboard heater level ad5x-main ad5x-eboard ad5x-ifs
step "motor"; "$SIM/motor/build.sh"

step "versions"
case $REF in v[0-9]*) TAG=$REF ;; *) TAG=none ;; esac
sed -i "/^# Until its first run/,/^# boards/d; s|^KILN_REPO=.*|KILN_REPO=$KILN_REPO|; s|^KILN_TAG=.*|KILN_TAG=$TAG|; s|^KILN_REV=.*|KILN_REV=$REV|" "$HERE/RELEASE"
V=$(sed -n 's/^HELIXSCREEN_VERSION *= *//p' "$KILN/buildroot/package/helixscreen/helixscreen.mk")
. "$SIM/helix/SOURCES"
if [ "$V" != "$HELIX_VERSION" ]; then
	C=$(git ls-remote "$HELIX_REPO" "refs/tags/$V^{}" "refs/tags/$V" | sort -k2 -r | head -n 1 | cut -f1)
	[ -n "$C" ] || { echo "HelixScreen has no tag $V" >&2; exit 1; }
	sed -i "s|^HELIX_COMMIT=.*|HELIX_COMMIT=$C|; s|^HELIX_VERSION=[^ ]*|HELIX_VERSION=$V|" "$SIM/helix/SOURCES"
fi
cat "$HERE/RELEASE" "$SIM/helix/SOURCES" | grep -v '^#'
