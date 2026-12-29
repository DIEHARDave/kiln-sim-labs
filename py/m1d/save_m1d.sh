#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# What py/m1d/stage_m1d.sh needs of a Sovol M1D, from the printer over SSH:
# its Klipper tree (no history, no camera pictures), its config's .cfg files
# and the macros they link to, the coil's temperature table and the screen's
# filament settings (user_config.ini). Nothing else of its disk: no Wi-Fi
# passwords, keys or account. It only reads.
#
# usage: py/m1d/save_m1d.sh sovol@PRINTER [FILE]    (default m1d.tar.gz)
set -euo pipefail
[ $# -ge 1 ] || { sed -n '3,/^set /p' "$0" | sed '$d'; exit 2; }
OUT=${2:-m1d.tar.gz}
umask 077
trap 'rm -f "$OUT.part"' EXIT
# (Klipper's own copies of printer.cfg, printer-<date>.cfg, stay there)
ssh "$1" sh -s > "$OUT.part" <<'EOF'
cd /
for p in home/sovol/klipper/Makefile home/sovol/klipper/COPYING home/sovol/klipper/klippy home/sovol/klipper/lib \
    home/sovol/klipper/scripts home/sovol/klipper/src home/sovol/printer_data/config/*.cfg home/sovol/mainsail-config/*.cfg \
    home/sovol/moonraker-timelapse/klipper_macro home/sovol/patch/.temperature_probe usr/local/etc/user_config.ini; do
    case $p in */printer-[0-9]*) continue ;; esac
    [ ! -e "$p" ] || printf '%s\n' "$p"
done | tar cz --exclude=__pycache__ --exclude='*.pyc' -T -
EOF
# (what stage_m1d.sh can't do without)
FILES=$(tar tzf "$OUT.part")
for p in klipper/klippy/ klipper/src/ printer_data/config/printer.cfg; do
    grep -q "^home/sovol/$p" <<< "$FILES" || { echo "no /home/sovol/$p on $1: nothing saved" >&2; exit 1; }
done
mv "$OUT.part" "$OUT"
ls -la "$OUT"
