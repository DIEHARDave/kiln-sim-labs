#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# A Kiln OS checkout with what the build scripts here need besides its
# files, made from public sources only: the Klipper tree of the boards'
# firmware (Kiln's tools/build_mcu.sh, without its Arm build) and SimpleFOC
# (Kiln's tools/fetch_simplefoc.sh), both pinned and patched by Kiln.
#
# usage: kiln/tree.sh REF DIR     REF a tag or a commit of Kiln OS
#   KILN_REPO= takes it from elsewhere; an existing DIR is moved to REF.
#   Prints the commit.
set -euo pipefail
KILN_REPO=${KILN_REPO:-https://github.com/kilnos-labs/kiln-os.git}
REF=${1:?usage: kiln/tree.sh REF DIR}
DIR=${2:?usage: kiln/tree.sh REF DIR}
[ -d "$DIR/.git" ] || git clone -q --filter=blob:none "$KILN_REPO" "$DIR" >&2
cd "$DIR"
git fetch -q --tags --force "$KILN_REPO" '+refs/heads/*:refs/remotes/from/*' >&2
git checkout -q --detach "$REF"

# as tools/build_mcu.sh --printer creator5 makes it: its revision, and the
# patches in number order, as commits with fixed dates, so that Klipper's
# version is the one Kiln's own builds have
K=$PWD/firmware/builds/klipper-mainline
REV=$(sed -n '/mainline)/,/;;/s/^ *KLIPPER_REV=\([0-9a-f]*\).*/\1/p' tools/build_mcu.sh | head -n 1)
[ -n "$REV" ] || { echo "no KLIPPER_REV in tools/build_mcu.sh" >&2; exit 1; }
[ -d "$K/.git" ] || git clone -q https://github.com/Klipper3d/klipper "$K" >&2
git -C "$K" fetch -q origin >&2
git -C "$K" checkout -q --force --detach "$REV"
for p in klipper/mcu-patches/shared/*.patch klipper/mcu-patches/creator5/*.patch; do
	printf '%s\t%s\n' "${p##*/}" "$PWD/$p"
done | LC_ALL=C sort | cut -f2- | while IFS= read -r p; do
	GIT_COMMITTER_NAME=ad5x GIT_COMMITTER_EMAIL=ad5x@localhost \
	GIT_COMMITTER_DATE="2026-10-15T00:00:00Z" \
		git -C "$K" am -q --committer-date-is-author-date "$p" >&2
done
rm -rf firmware/builds/simplefoc
tools/fetch_simplefoc.sh >&2
git rev-parse HEAD
