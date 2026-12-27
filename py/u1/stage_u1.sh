#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# The Snapmaker U1 for the page, all from Snapmaker's published Klipper
# source (https://github.com/Snapmaker/u1-klipper, GPLv3):
#   git clone https://github.com/Snapmaker/u1-klipper.git
#   git -C u1-klipper checkout 7ac453b5     # release 2.1.0
#
#  - public/fw/u1-main.bin, u1-head.bin: its firmware for the main board and
#    the toolheads, built with its own configs (lava/at32f403a_config,
#    at32f415_config; needs arm-none-eabi-gcc)
#  - public/klippy/u1.zip, unpacked at / in place of klippy.zip when the U1
#    boots: its klippy, with its chelper built for Pyodide
#    (build_chelper.sh); the lockstep glue (greenlet.py, kiln_lockstep.py)
#    and the U1 host's stand-ins: py/u1/host (spidev, gpiod), py/u1/pyodide
#    (paho-mqtt with no broker); config/u1/, its lava/printer.cfg with the
#    main board on the page's device
#  - Pyodide's numpy and cryptography wheels (flow_calibrator,
#    filament_protocol) in public/pyodide/, checked against its
#    lock file, if they aren't there yet
#
# usage: py/u1/stage_u1.sh [<u1-klipper checkout>]   (after py/stage.sh)
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
SIM=$(cd "$HERE/../.." && pwd)
U1=$(cd "${1:-$HOME/workspace/u1-klipper-2.1.0}" && pwd)
T=$(mktemp -d)
trap 'rm -rf "$T" "$T.fw" "$T.zip" "$T.whl"' EXIT
mkdir -p "$SIM/public/fw" "$SIM/public/klippy"
# the firmware, in a folder of its own: the checkout stays as it is.
# CONFIG_WANT_SC7A20 on the make line: Snapmaker's configs set it, but its
# src/Kconfig has no such symbol, so make's config sync drops it and the
# toolheads would miss query_sc7a20 (the accelerometer)
for b in main:at32f403a_config head:at32f415_config; do
    F=$T.fw/${b%%:*}
    mkdir -p "$F"
    cp "$U1/lava/${b#*:}" "$F/.config"
    make -s -C "$U1" KCONFIG_CONFIG="$F/.config" OUT="$F/out/" olddefconfig
    make -s -C "$U1" KCONFIG_CONFIG="$F/.config" OUT="$F/out/" CONFIG_WANT_SC7A20=y -j"$(nproc)"
    install -m 644 "$F/out/klipper.bin" "$SIM/public/fw/u1-${b%%:*}.bin"
done
mkdir -p "$T/klippy" "$T/home/pyodide" "$T/config/u1" "$T/gcodes"
touch "$T/gcodes/.keep"
(cd "$U1/klippy" && find . -name __pycache__ -prune -o \( -name '*.py' -o -name '*.cfg' \) -print | cpio -pdm --quiet "$T/klippy")
CH=$(mktemp -d)
CHELPER_OUT=$CH "$SIM/py/build_chelper.sh" "$U1/klippy"
cp "$CH/c_helper.so" "$T/klippy/chelper/"
rm -rf "$CH"
cp "$SIM/py/greenlet.py" "$SIM/py/kiln_lockstep.py" "$SIM/py/kiln_shims.py" "$SIM/py/u1/host/spidev.py" "$SIM/py/u1/host/gpiod.py" "$T/home/pyodide/"
cp -r "$HERE/pyodide/paho" "$HERE/pyodide/pwd.py" "$HERE/pyodide/grp.py" "$HERE/pyodide/kiln_bundle.py" "$T/home/pyodide/"
# the RFID reader's thread runs as a reactor callback (py/kiln_shims.py)
echo /klippy/extras/fm175xx_reader.py > "$T/home/pyodide/kiln-sim-addons.txt"
# the main board on the page's device; the toolheads keep Snapmaker's
# USB names (the page puts their boards at /dev/serial/by-path/..., the
# head machine is a USB CDC device, src/emu/u1world.js U1_HEAD_PATHS)
cp "$U1/lava/printer.cfg" "$U1/lava/fluidd.cfg" "$U1/lava/xyz_offset_calibration.cfg" "$T/config/u1/"
MCU_CFG=$T/config/u1/printer.cfg
# (and the G-code files where the page puts them)
sed -i 's|^path: /home/lava/printer_data/gcodes$|path: /gcodes|' "$T/config/u1/fluidd.cfg"
sed -i -e 's|^serial: /dev/ttyS6$|serial: /dev/kiln|' "$MCU_CFG"
for d in kiln serial/by-path/platform-xhci-hcd.0.auto-usb-0:1.3:1.0 serial/by-path/platform-xhci-hcd.0.auto-usb-0:1.4:1.0 \
         serial/by-path/platform-xhci-hcd.0.auto-usb-0:1.2:1.0 serial/by-path/platform-xhci-hcd.0.auto-usb-0:1.1:1.0; do
    grep -q "^serial: /dev/$d$" "$MCU_CFG" || { echo "no /dev/$d in $MCU_CFG" >&2; exit 1; }
done
# the factory's bed mesh, where Snapmaker's bed_mesh keeps it
# (snapmaker/bed_mesh_default.json; without it klippy says "Failed to
# decode JSON from profile [default]" and takes printer.cfg's placeholder,
# 12 mm all over): the simulator's bed is flat, so a flat mesh on
# printer.cfg's grid
mkdir -p "$T/config/u1/snapmaker"
python3 - "$T/config/u1/snapmaker/bed_mesh_default.json" <<'PY'
import json, sys
mesh = {"version": 1, "profile": {"points": [[0.0] * 5 for _ in range(5)], "mesh_params": {
    "min_x": 20.0, "max_x": 240.0, "min_y": 20.0, "max_y": 240.0, "x_count": 5, "y_count": 5,
    "mesh_x_pps": 2, "mesh_y_pps": 2, "algo": "lagrange", "tension": 0.2}}}
json.dump(mesh, open(sys.argv[1], "w"))
PY
(cd "$T" && zip -qr "$T.zip" .)
mv -f "$T.zip" "$SIM/public/klippy/u1.zip"
ls -la "$SIM/public/klippy/u1.zip"
# Pyodide's own packages the U1's klippy imports, beside the others
PY=$SIM/public/pyodide
VER=$(jq -r .version "$SIM/node_modules/pyodide/package.json")
for pkg in numpy cryptography six; do
    f=$(jq -r --arg p "$pkg" '.packages[$p].file_name // empty' "$PY/pyodide-lock.json")
    [ -n "$f" ] || continue
    if [ ! -f "$PY/$f" ]; then
        curl -fsSL -o "$T.whl" "https://cdn.jsdelivr.net/pyodide/v$VER/full/$f"
        echo "$(jq -r --arg p "$pkg" '.packages[$p].sha256' "$PY/pyodide-lock.json")  $T.whl" | sha256sum -c --quiet
        install -m 644 "$T.whl" "$PY/$f"
    fi
    echo "pyodide: $f"
done
