#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Put lockstep klippy's files where the page loads them (public/, git-
# ignored): Pyodide (public/pyodide/), klippy's tree with the glue and the
# configs as one zip, and chelper built for Pyodide (public/klippy/).
#
# usage: py/stage.sh [<klippy dir>]   (default build/klippy/klippy, made by
#                                      qemu/klippy_tree.sh)
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
SIM=$(cd "$HERE/.." && pwd)
KLIPPY=$(cd "${1:-$SIM/build/klippy/klippy}" && pwd)
mkdir -p "$SIM/public/pyodide" "$SIM/public/klippy"
cp "$SIM"/node_modules/pyodide/{pyodide.mjs,pyodide.asm.mjs,pyodide.asm.wasm,python_stdlib.zip,pyodide-lock.json} \
   "$SIM"/node_modules/pyodide/*.whl "$SIM/public/pyodide/"
# numpy, for Klipper's resonance tools (the V400's accelerometer): Pyodide's
# own build of it, checked against its lock file
NUMPY=$(jq -r '.packages.numpy.file_name' "$SIM/public/pyodide/pyodide-lock.json")
if [ ! -f "$SIM/public/pyodide/$NUMPY" ]; then
    N=$(mktemp)
    if curl -fsSL -o "$N" "https://cdn.jsdelivr.net/pyodide/v$(jq -r .version "$SIM/node_modules/pyodide/package.json")/full/$NUMPY" \
       && echo "$(jq -r '.packages.numpy.sha256' "$SIM/public/pyodide/pyodide-lock.json")  $N" | sha256sum -c --quiet; then
        install -m 644 "$N" "$SIM/public/pyodide/$NUMPY"
    else
        echo "warning: no numpy ($NUMPY): the V400 won't start with its accelerometer" >&2
    fi
    rm -f "$N"
fi
"$HERE/build_chelper.sh" "$KLIPPY"
# the zip unpacks at / : klippy/..., home/pyodide/*.py, config/*.cfg
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/klippy" "$T/home/pyodide" "$T/config"
# the printer's data folders Kiln's config names ([virtual_sdcard],
# [save_variables]); the zip keeps a folder only with a file in it
mkdir -p "$T/home/klipper/printer_data/config" "$T/home/klipper/printer_data/gcodes"
touch "$T/home/klipper/printer_data/gcodes/.keep" "$T/home/klipper/printer_data/config/.keep"
# ... and ~/printer_data, where Kiln's T1 power-loss checkpoint goes
mkdir -p "$T/home/pyodide/printer_data" && touch "$T/home/pyodide/printer_data/.keep"
(cd "$KLIPPY" && find . -name __pycache__ -prune -o \( -name '*.py' -o -name '*.cfg' \) -print | cpio -pdm --quiet "$T/klippy")
cp "$SIM/public/klippy/c_helper.so" "$T/klippy/chelper/"
cp "$HERE/greenlet.py" "$HERE/kiln_lockstep.py" "$HERE/kiln_shims.py" "$T/home/pyodide/"
cp "$HERE"/config/*.cfg "$T/config/"
# Kiln OS's own Creator 5 config (config/c5-kiln.cfg, config/kiln/)
python3 "$HERE/kiln_c5_config.py" "${KILN:-$HOME/workspace/kiln-c5-integration3}" "$T/config"
# ... and its Flashforge AD5X config (config/ad5x-kiln.cfg, config/kiln-ad5x/)
python3 "$HERE/kiln_ad5x_config.py" "${KILN:-$HOME/workspace/kiln-c5-integration3}" "$T/config"
# The Kiln OS builds the page offers (Simulator Settings, Kiln OS build):
# release, Kiln's latest release tag (the tree above: the Creator 5's and
# the AD5X's configs, their firmware, klippy's extras from
# qemu/klippy_tree.sh), and dev, a development branch (KILN_FLSUN below): the Creator 5's config from it
# in config/dev/, with its extras over klippy's ("# kiln-sim: extras").
# The T1 and V400 are on dev only (no release has them yet).
KDEV=${KILN_FLSUN:-$HOME/workspace/kiln-flsunt1}
if [ -d "$KDEV/klipper/creator5" ]; then
    DV=$T/config/dev
    mkdir -p "$DV/kiln-extras"
    python3 "$HERE/kiln_c5_config.py" "$KDEV" "$DV"
    cp "$HERE"/config/c5-kiln-1.7a.cfg "$HERE"/config/c5-kiln-toolchange.cfg "$DV/"
    { echo '# kiln-sim: extras kiln-extras'; cat "$HERE/config/c5-kiln-toolchange-live.cfg"; } \
        > "$DV/c5-kiln-toolchange-live.cfg"
    cp "$KDEV"/klipper/common/extras/*.py "$KDEV"/klipper/creator5/extras/*.py "$DV/kiln-extras/"
fi
jq -n --arg rn "${KILN_RELEASE_NAME:-v1.3.0}" \
      --arg rc "$(git -C "${KILN:-$HOME/workspace/kiln-c5-integration3}" rev-parse --short HEAD 2>/dev/null || true)" \
      --arg dn "${KILN_DEV_NAME:-flsunt1}" --arg dc "$(cat "$KDEV/COMMIT" 2>/dev/null || true)" \
      --argjson fl "$([ -d "$KDEV/klipper/flsunt1" ] && echo true || echo false)" \
      '{release: {name: $rn, commit: $rc, printers: ["creator5pro", "ad5x"]},
        dev: {name: $dn, commit: $dc, printers: (["creator5pro"] + (if $fl then ["flsunt1", "flsunv400"] else [] end))}}' \
      > "$SIM/public/klippy/builds.json"
# The V400's accelerometer board (emulated: qemu/hw/arm/kiln_adxl.c): Kiln
# OS's firmware for it and its flashing tool, where the image has them, and
# the image's settings. KILN_ADXL_FW: a build's klipper.bin, klipper.dict,
# ramflash.bin and shim.bin (kiln-flsun-mcu's mcu/adxl/). FLSun's own
# firmware, which a board comes with, is a dump of a real one (128 KB:
# KILN_ADXL_FLASH), copied to public/fw/v400-adxl-flash.bin. Without the
# two the board is Klipper's code in WebAssembly, already set up.
AFWD=${KILN_ADXL_FW-$HOME/workspace/kiln-adxl-fw}
MCUP=$KDEV/buildroot/package/kiln-flsun-mcu/src
unset KILN_ADXL_FW
mkdir -p "$SIM/public/fw"
if [ -n "$AFWD" ] && [ -f "$AFWD/klipper.bin" ] && [ -f "$MCUP/kiln_flsun_adxl.py" ]; then
    export KILN_ADXL_FW=$AFWD
    L=$T/usr/lib/kiln-flsun-mcu
    mkdir -p "$L/mcu/adxl" "$L/mcu/firmware" "$T/data/ad5x"
    cp "$MCUP/kiln_flsun_adxl.py" "$L/"
    cp "$AFWD"/{klipper.bin,klipper.dict,ramflash.bin,shim.bin} "$L/mcu/adxl/"
    cp "$KDEV/buildroot/board/flsunv400/t1-mcu.conf" "$T/data/ad5x/"
    # the mainboard here runs this simulator's build (t1-flash.bin), which
    # stands for the one Kiln OS ships: no prompt to flash it
    python3 - "$SIM/public/fw/t1-flash.bin" "$L/mcu/firmware/klipper.dict" <<'PY'
import json, sys, zlib
image, version = open(sys.argv[1], 'rb').read(), None
for i in range(len(image) - 1):
    if image[i] == 0x78 and image[i + 1] in (0x01, 0x9c, 0xda):
        try:
            version = json.loads(zlib.decompressobj().decompress(image[i:]))['version']
        except (zlib.error, ValueError, KeyError, TypeError):
            continue
json.dump({'version': version}, open(sys.argv[2], 'w'))
PY
    cp "$HERE/kiln_adxl.py" "$T/home/pyodide/"
    FLASH=${KILN_ADXL_FLASH:-$AFWD/stock.bin}
    if [ -f "$FLASH" ]; then cp "$FLASH" "$SIM/public/fw/v400-adxl-flash.bin"; fi
    echo "V400 accelerometer board: Kiln's firmware from $AFWD"
else
    echo "no accelerometer firmware (${AFWD:-off}) or tool in $KDEV: the V400's board comes set up"
    rm -f "$SIM/public/fw/v400-adxl-flash.bin"
fi
# Kiln OS's FLSun T1 and V400 configs (config/t1-kiln.cfg, v400-kiln.cfg,
# config/kiln-flsun/), from a Kiln OS tree with the FLSun printers, if
# there is one (the page's ?config=kiln on the deltas)
if [ -d "$KDEV/klipper/flsunt1" ]; then
    python3 "$HERE/kiln_flsun_config.py" "$KDEV" "$T/config"
fi
# Your own Klipper add-ons, on top: the simulator has none, only the
# hardware they use (the Peripherals card). KILN_SIM_ADDONS names folders
# (colon-separated) laid over the printer's files: klippy/extras/*.py, a
# Python package of its own in home/pyodide/, and its printer config as
# config/kiln-sim-<name>.cfg, which the page's configs include
if [ -n "${KILN_SIM_ADDONS:-}" ]; then
    IFS=: read -ra ADDONS <<< "$KILN_SIM_ADDONS"
    for a in "${ADDONS[@]}"; do
        [ -d "$a" ] || { echo "KILN_SIM_ADDONS: no folder $a" >&2; exit 1; }
        files() { (cd "$a" && find . \( -name __pycache__ -o -name .git \) -prune -o -type f "$@" -print); }
        # an add-on brings its own modules, not another of Klipper's or Kiln's
        files -name '*.py' | while read -r f; do
            if [ -e "$T/$f" ]; then
                echo "warning: $a: ${f#./} replaces the one there (Klipper's, Kiln's or another add-on's)" >&2
            elif [[ $f == ./klippy/extras/* ]] && compgen -G "$T/config/*/*extras/${f##*/}" > /dev/null; then
                echo "warning: $a: ${f#./} is one of Kiln's too, and Kiln's is used with its configs" >&2
            fi
        done
        files | (cd "$a" && cpio -pdmu --quiet "$T")
        files -name '*.py' | sed 's|^\.||' >> "$T/home/pyodide/kiln-sim-addons.txt"
        for c in "$a"/config/kiln-sim-*.cfg; do
            if [ -f "$c" ] && [ -d "$T/config/dev" ]; then cp "$c" "$T/config/dev/"; fi
        done
        echo "add-on on top: $a"
    done
fi
rm -f "$SIM/public/klippy/klippy.zip"
(cd "$T" && zip -qr "$SIM/public/klippy/klippy.zip" .)
# The firmware images the page boots (public/fw/), from Kiln OS's build:
# the main board's .bin as flashed, the N32 boards' .hex as flash images
# (the application at 0x10000, after stock's boot loader)
FW=${KILN_FW:-$(ls -d "$HOME"/workspace/kiln-c5-integration3/firmware/builds/creator5/v* | sort -V | tail -1)}
mkdir -p "$SIM/public/fw"
cp "$FW/mainboard.bin" "$FW/mainboard-stageb.bin" "$SIM/public/fw/"
# an Intel hex as a flash image from 0x08000000
hex2bin() {
    python3 - "$1" "$2" <<'PY'
import sys
data, base = {}, 0
for line in open(sys.argv[1]):
    rec = bytes.fromhex(line.strip()[1:])
    n, addr, kind, body = rec[0], int.from_bytes(rec[1:3], "big"), rec[3], rec[4:4 + rec[0]]
    if kind == 0:
        for i, b in enumerate(body):
            data[base + addr + i] = b
    elif kind == 4:
        base = int.from_bytes(body, "big") << 16
lo, hi = 0x08000000, max(data) + 1
img = bytearray(b"\xff" * (hi - lo))
for a, b in data.items():
    img[a - lo] = b
open(sys.argv[2], "wb").write(img)
PY
}
for b in heaterboard eboard; do
    hex2bin "$FW/$b.hex" "$SIM/public/fw/$b.bin"
done
echo "firmware from $FW"
# The AD5X's: Kiln OS's builds for its main and toolhead boards, in its
# tree (the newest folder with both)
AFW=$(for d in $(ls -d "${KILN:-$HOME/workspace/kiln-c5-integration3}"/klipper/mcu-firmware/v* 2>/dev/null | sort -V); do
    if [ -f "$d/mainboard.bin" ] && [ -f "$d/eboard.hex" ]; then echo "$d"; fi; done | tail -1)
if [ -n "$AFW" ]; then
    cp "$AFW/mainboard.bin" "$SIM/public/fw/ad5x-mainboard.bin"
    hex2bin "$AFW/eboard.hex" "$SIM/public/fw/ad5x-eboard.bin"
    echo "AD5X firmware from $AFW"
fi
ls -la "$SIM/public/klippy" "$SIM/public/pyodide" "$SIM/public/fw" | head -30
