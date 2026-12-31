#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# The Creator 5's tool change tests against the known failures
# (kiln/heads-known.txt): fails on a new one.
set -uo pipefail
cd "$(dirname "$0")/.."
log=$(mktemp)
trap 'rm -f "$log"' EXIT
node --experimental-wasm-jspi mcu/test/heads.mjs c5 | tee "$log"
rc=${PIPESTATUS[0]}
known=$(grep -v '^#' kiln/heads-known.txt | sort)
failed=$(sed -n 's/^failed: //p' "$log" | tail -n 1 | sed 's/, /\n/g' | sort)
if [ -z "$failed" ]; then
	[ "$rc" = 0 ] || { echo "heads.sh: the tests ended with $rc and named none that failed" >&2; exit 1; }
fi
new=$(comm -23 <(echo "$failed") <(echo "$known") | grep . || true)
gone=$(comm -13 <(echo "$failed") <(echo "$known") | grep . || true)
[ -z "$gone" ] || printf 'heads.sh: pass now, take them out of kiln/heads-known.txt:\n%s\n' "$gone"
[ -z "$new" ] || { printf 'heads.sh: NEW failures:\n%s\n' "$new"; exit 1; }
echo "heads.sh: no new failures"
