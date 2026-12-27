#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# The Flashforge AD5X on Kiln OS for the WebAssembly boards (mcu/): Kiln's
# klippy as its image has it (py/kiln_klippy.sh's Klipper with the AD5X's
# extras), and Kiln's config laid out as on the printer, as one zip that
# unpacks at / in Pyodide (src/kiln/klippy-ad5x.zip). Kiln's files go in as
# they are:
#
#   /usr/share/ad5x/config/   klipper/ad5x/*.cfg and klipper/common's
#   /usr/share/ad5x/plugins/  Kiln's own plugins
#   /run/ad5x/ifs-mcu/        generic-flashforge-ifs.cfg, as S61klipper links
#                             it when the IFS answers as Klipper (IFS_FIRMWARE=stock:
#                             left out)
#   /home/klipper/printer_data/config/  the first-boot files and macros/
#   /data/ad5x/plugins/<name> further plugins, enabled: PLUGINS="dir ..."
#                             (a built tree, as Happy Hare's tools/build.sh
#                             writes it)
#
# usage: [KILN=<Kiln OS checkout>] [PLUGINS="dir ..."] [OUT=file.zip] py/stage_ad5x.sh
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
SIM=$(cd "$HERE/.." && pwd)
KILN=${KILN:-$HOME/workspace/kiln-c5-dl}
KL=$KILN/klipper
OUT=${OUT:-$SIM/src/kiln/klippy-ad5x.zip}
# the committed bundle is Kiln's own, without add-ons
[ -z "${PLUGINS:-}" ] || [ "$OUT" != "$SIM/src/kiln/klippy-ad5x.zip" ] || { echo "PLUGINS needs an OUT= of its own" >&2; exit 1; }
PRINTER=ad5x "$HERE/kiln_klippy.sh"
KLIPPY=$SIM/build/klippy-kiln-ad5x/klippy
CHELPER_OUT=$SIM/build/klippy-kiln-ad5x "$HERE/build_chelper.sh" "$KLIPPY"

T=$(mktemp -d)
trap 'rm -rf "${T:?}"' EXIT
mkdir -p "$T/klippy" "$T/home/pyodide"
(cd "$KLIPPY" && find . -name __pycache__ -prune -o \( -name '*.py' -o -name '*.cfg' \) -print | cpio -pdm --quiet "$T/klippy")
cp "$SIM/build/klippy-kiln-ad5x/c_helper.so" "$T/klippy/chelper/"
cp "$HERE/greenlet.py" "$HERE/kiln_lockstep.py" "$HERE/kiln_shims.py" "$T/home/pyodide/"

S=$T/usr/share/ad5x CFG=$T/home/klipper/printer_data/config
mkdir -p "$S/config" "$S/plugins" "$T/usr/share/kiln/klipper" "$T/run/ad5x/ifs-mcu" "$T/etc/kiln" \
    "$T/data/ad5x/plugins" "$CFG/macros" "$T/home/klipper/printer_data/gcodes" "$T/home/klipper/printer_data/logs"
for f in "$KL"/ad5x/*.cfg; do
    case ${f##*/} in
        printer.cfg|unit.cfg|local.cfg|plugins.cfg) cp "$f" "$CFG/" ;;
        *) cp "$f" "$S/config/" ;;
    esac
done
cp "$KL"/common/*.cfg "$S/config/"
cp "$KL/common/kiln.cfg" "$KL/common/kiln-macros.cfg" "$T/usr/share/kiln/klipper/"
cp "$KL"/ad5x/macros/*.cfg "$CFG/macros/"
cp -r "$KL"/plugins/. "$S/plugins/"
cp "$KL/plugin-catalog.json" "$KL/catalog-key.json" "$S/"
python3 "$KILN/buildroot/board/common/kiln_device.py" json "$KILN/buildroot/board/ad5x/device.toml" \
    > "$T/etc/kiln/device.json"
# the four spools of the 3D view (src/view/ad5x.ts AD5X_SPOOLS), as set on
# the printer's screen
cat > "$CFG/variables.cfg" <<'V'
[Variables]
ifs_materials = [{'type': 'PLA', 'color': 'E8743B'}, {'type': 'PLA', 'color': '4F86C6'}, {'type': 'PLA', 'color': '63A46C'}, {'type': 'PLA', 'color': 'D9D9D6'}]
V
OWNS=0
for p in ${PLUGINS:-}; do
    name=$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['name'])" "$p/plugin.json")
    [[ $name =~ ^[a-z0-9][a-z0-9_-]*$ ]] || { echo "$p: plugin name '$name'" >&2; exit 1; }
    cp -r "$p" "$T/data/ad5x/plugins/$name"
    echo "[include /data/ad5x/plugins/$name/plugi[n].cfg]" >> "$CFG/plugins.cfg"
    grep -q '"owns_ifs": *true' "$p/plugin.json" && OWNS=1
done
if [ "${IFS_FIRMWARE:-klipper}" = klipper ]; then
    : > "$T/run/ad5x/ifs-klipper"
    # a plugin that drives the IFS brings its own pins (S61klipper)
    [ "$OWNS" = 1 ] || cp "$KL/ad5x/generic-flashforge-ifs.cfg" "$T/run/ad5x/ifs-mcu/"
fi
# S61klipper writes it from plugins.cfg before Klipper starts
cp "$CFG/plugins.cfg" "$CFG/plugins-active.cfg"
mkdir -p "$(dirname "$OUT")"
rm -f "$OUT"
(cd "$T" && zip -qr "$OUT" .)
ls -la "$OUT"
