#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Kiln's HelixScreen for the browser, from source: upstream HelixScreen at
# the version Kiln OS pins, Kiln's patches for the printer's image (in the
# order Buildroot applies them: shared, then creator5 or ad5x), then this
# folder's patches (the WebAssembly port: helix/patches/), built with
# Emscripten. The result (build/helix-src, build/helix-ad5x) is what
# py/stage_helix.sh stages and the release carries (helix/RELEASE).
#
# PRINTER=m1d: the Sovol M1D, which runs no Kiln OS: upstream HelixScreen as
# it is, at the version that knows the printer (HELIX_VERSION_M1D), with
# this folder's patches and patches/m1d. Its build is build/helix-m1d.
#
# Needs: git, python3 (with a venv for cmake/ninja), make, a host C++
# compiler (HelixScreen's own generators), emsdk (EMSDK, default
# ~/.local/emsdk) with the version in helix/EMSDK_VERSION.
#
# usage: [PRINTER=creator5|ad5x|m1d] [WORK=<dir>] [KILN=<Kiln OS checkout at KILN_REV>] helix/build.sh
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
. "$HERE/SOURCES"
PRINTER=${PRINTER:-creator5}
case $PRINTER in
creator5) tree=helix-src ;;
ad5x) tree=helix-ad5x ;;
m1d) tree=helix-m1d HELIX_VERSION=$HELIX_VERSION_M1D HELIX_COMMIT=$HELIX_COMMIT_M1D ;;
*) echo "PRINTER is creator5, ad5x or m1d" >&2; exit 2 ;;
esac
WORK=${WORK:-$HERE/../build/$tree}
KILN=${KILN:-$HOME/workspace/kiln-c5-dl}
EMSDK=${EMSDK:-$HOME/.local/emsdk}

if [ ! -d "$WORK/.git" ]; then
	git clone --depth 1 --branch "$HELIX_VERSION" "$HELIX_REPO" "$WORK"
	git -C "$WORK" submodule update --init --depth 1
fi
cd "$WORK"
[ "$(git rev-parse HEAD)" = "$HELIX_COMMIT" ] || { echo "$HELIX_VERSION is not the commit helix/SOURCES names" >&2; exit 1; }
[ "$PRINTER" = m1d ] || git -C "$KILN" cat-file -e "$KILN_REV^{commit}" || {
	echo "Kiln checkout $KILN lacks $KILN_REV (fetch $KILN_REPO)" >&2
	exit 1
}
if [ ! -f .kiln-sim-patched ]; then
	kiln="shared $PRINTER"
	[ "$PRINTER" != m1d ] || kiln=
	for dir in $kiln; do
		for p in $(git -C "$KILN" ls-tree --name-only "$KILN_REV" "buildroot/patches/$dir/helixscreen/" | sort); do
			git -C "$KILN" show "$KILN_REV:$p" | patch -p1 --no-backup-if-mismatch -s
		done
	done
	# HelixScreen's own submodule patches and generated files (host tools)
	make apply-patches translation-packs build/generated/contributors.h
	for p in "$HERE"/patches/*.patch; do
		# (the M1D: what changed upstream since is in patches/m1d)
		patch -p1 --no-backup-if-mismatch -s < "$p" || [ "$PRINTER" = m1d ]
	done
	if [ "$PRINTER" = m1d ]; then
		rm src/network/network_tester.cpp.rej src/application/display_sleep_controller.cpp.rej
		[ -z "$(find . -name '*.rej')" ] || { echo "helix/patches no longer fit $HELIX_VERSION" >&2; exit 1; }
		for p in "$HERE"/patches/m1d/*.patch; do
			patch -p1 --no-backup-if-mismatch -s < "$p"
		done
	fi
	patch -d lib/lvgl -p1 --no-backup-if-mismatch -s < wasm/lvgl-sdl-mouse-emscripten.patch
	patch -d lib/libhv -p1 --no-backup-if-mismatch -s < wasm/libhv-wasm-http.patch
	touch .kiln-sim-patched
fi

# shellcheck disable=SC1091
source "$EMSDK/emsdk_env.sh" >/dev/null
[ -d .venv ] || { python3 -m venv .venv && .venv/bin/pip -q install cmake ninja; }
export PATH=$PWD/.venv/bin:$PATH
emcmake cmake -S wasm -B build/wasm -G Ninja -DCMAKE_BUILD_TYPE=Release -DKILN_PRINTER="$PRINTER"
cmake --build build/wasm -j"${JOBS:-16}"
echo "built: $WORK/build/wasm/helix-screen.{mjs,wasm}"
