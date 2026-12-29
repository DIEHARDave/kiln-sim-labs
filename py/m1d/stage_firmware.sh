#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# The M1D's firmware from any Klipper tree, as it would be flashed, and that
# tree's klippy: for the seven emulated boards (mcu/test/m1dfirmware.mjs).
# Nothing here goes near a printer.
#
# usage: py/m1d/stage_firmware.sh KLIPPER [OUT [CONFIG]]
#   KLIPPER: a Klipper checkout, Sovol's (kilnos-labs/klipper-sovol-m1d) or
#            stock. What is committed there is built (git archive); the
#            checkout itself isn't touched
#   OUT:     default build/m1d-firmware: <board>.bin, .dict, klippy.zip
#   CONFIG:  the folder with its printer.cfg; default py/m1d/config for
#            Sovol's Klipper, py/m1d/stock for stock
# Sovol's Klipper has each board's id in its source (chipid.c), to change
# before each build. Stock's comes from the chip; the emulated boards have
# one each (py/m1d/stock/printer.cfg).
# Needs arm-none-eabi-gcc, and docker (Emscripten) for klippy's C helper.
set -euo pipefail
case ${1:--} in -*) sed -n '2,/^set /p' "$0" | sed '$d'; exit 2 ;; esac
HERE=$(cd "$(dirname "$0")" && pwd)
SIM=$(cd "$HERE/../.." && pwd)
K=$(realpath "$1")
OUT=${2:-$SIM/build/m1d-firmware}
mkdir -p "$OUT"
OUT=$(realpath "$OUT")
T=$(mktemp -d)
trap 'rm -rf "${T:?}"' EXIT
mkdir "$T/k" "$T/z"
git -C "$K" archive HEAD | tar x -C "$T/k"
ID=$T/k/src/stm32/chipid.c
if grep -q custumUID "$ID"; then SOVOL=1; else SOVOL=; fi
CONFIG=${3:-$HERE/$([ -n "$SOVOL" ] && echo config || echo stock)}
cp "$ID" "$T/chipid.c"

build() {       # BOARD CHIP ID_BYTE
    # (behind the board's boot loader: 32 KiB on the F407s, 8 KiB on the
    # F103s, said here so that a change of Klipper's defaults can't move it)
    local menu=MMENU start=8000 at=0x8008000 chip="CONFIG_MACH_STM32$2=y"
    [ "$2" = F407 ] || { start=2000; at=0x8002000; }
    chip+=$'\n'"CONFIG_STM32_FLASH_START_$start=y"
    # the bridge's USB on PA11/PA12, every board's CAN on PB8/PB9 at 1 Mbit
    [ "$1" != mcu ] || { menu=CMENU; chip+=$'\nCONFIG_STM32_USBCANBUS_PA11_PA12=y'; }
    if [ -n "$SOVOL" ]; then
        cp "$T/chipid.c" "$ID"
        if [ "$2" = F103 ]; then sed -i "/CHIP_UID_LEN -1\] = 0x80;/s/0x80/$3/" "$ID"
        else sed -i "/custumUID\[\] = {/s/0x8f }/$3 }/" "$ID"; fi
        grep -q "custumUID.*$3[; ]" "$ID" || { echo "$1: can't set its id in chipid.c" >&2; exit 1; }
    fi
    printf '%s\n' CONFIG_LOW_LEVEL_OPTIONS=y CONFIG_MACH_STM32=y "$chip" \
        "CONFIG_STM32_${menu}_CANBUS_PB8_PB9=y" CONFIG_CANBUS_FREQUENCY=1000000 > "$T/k/.config"
    { make -C "$T/k" olddefconfig && make -C "$T/k" clean && make -C "$T/k" -j"$(nproc)"; } > "$T/$1.log" 2>&1 \
        || { tail -20 "$T/$1.log" >&2; exit 1; }
    grep -qx "CONFIG_FLASH_APPLICATION_ADDRESS=$at" "$T/k/.config" \
        || { echo "$1: not linked for $at" >&2; exit 1; }
    cp "$T/k/out/klipper.bin" "$OUT/$1.bin"
    cp "$T/k/out/klipper.dict" "$OUT/$1.dict"
    echo "$1: $(stat -c %s "$OUT/$1.bin") bytes"
}
build mcu F407 0x48
build main F407 0x8f
build t0 F103 0x91
build flex F103 0x92
build nozzle F103 0x8b
build feed F103 0x88
build chamber F103 0x93

# its klippy, with the config where Sovol's Klipper has it
C=$T/z/home/sovol/printer_data
mkdir -p "$T/z/klippy" "$T/z/home/pyodide" "$T/z/sys/class/thermal/thermal_zone0" "$C/config" "$C/gcodes" "$C/logs"
(cd "$T/k/klippy" && find . -name __pycache__ -prune -o -type f \( -name '*.py' -o -name '*.cfg' \) -print | cpio -pdm --quiet "$T/z/klippy")
CHELPER_OUT=$T/chelper "$SIM/py/build_chelper.sh" "$T/k/klippy" > "$T/chelper.log" 2>&1 || { tail -20 "$T/chelper.log" >&2; exit 1; }
cp "$T/chelper/c_helper.so" "$T/z/klippy/chelper/"
cp "$SIM/py/greenlet.py" "$SIM/py/kiln_lockstep.py" "$SIM/py/kiln_shims.py" "$HERE"/pyodide/*.py "$T/z/home/pyodide/"
echo 45000 > "$T/z/sys/class/thermal/thermal_zone0/temp"
if [ -f "$CONFIG/temperature_probe" ]; then
    mkdir -p "$T/z/home/sovol/patch"
    cp "$CONFIG/temperature_probe" "$T/z/home/sovol/patch/.temperature_probe"
fi
cp "$CONFIG"/*.cfg "$C/config/"
rm -f "$OUT/klippy.zip"
(cd "$T/z" && zip -qr "$OUT/klippy.zip" .)
echo "$(git -C "$K" describe --tags --always --dirty) (${SOVOL:+Sovol}${SOVOL:-stock}), config $(basename "$CONFIG")" | sed 's/Sovol1/Sovol/' | tee "$OUT/BUILD.txt"
