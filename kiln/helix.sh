#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# HelixScreen for one printer from the Kiln OS release in kiln/RELEASE, into
# public/helix/ (helix/README.md).
#
# usage: [EMSDK=<dir>] kiln/helix.sh creator5|ad5x [DIR]   DIR: Kiln's checkout
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
SIM=$(cd "$HERE/.." && pwd)
export PRINTER=${1:?usage: kiln/helix.sh creator5|ad5x [DIR]}
KILN=${2:-$SIM/build/kiln-os}
. "$HERE/RELEASE"
[ -d "$KILN/.git" ] || git clone -q --filter=blob:none "$KILN_REPO" "$KILN"
git -C "$KILN" cat-file -e "$KILN_REV^{commit}" 2>/dev/null || git -C "$KILN" fetch -q --tags --force "$KILN_REPO" '+refs/heads/*:refs/remotes/from/*'
export KILN
bash "$SIM/helix/build.sh"
bash "$SIM/py/stage_helix.sh"
