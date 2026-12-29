#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# The Sovol M1D for the page, one of two ways:
#
#  - without a BACKUP: Sovol's Klipper as kilnos-labs publishes it (GPLv3,
#    KLIPPER_REPO below) with this repository's own config, py/m1d/config/.
#    Nothing in it is from anybody's printer. Goes to src/m1d/, which is
#    committed: kilnos.org and a fresh clone run it. The config stays out of
#    its klippy.zip: the page takes it from py/m1d/config/
#  - with one: the owner's own printer, its Klipper and Sovol's config. None
#    of those files are in this repository, and what this makes of them
#    stays on this computer: public/m1d/ (git-ignored), which the dev
#    server's page takes instead of src/m1d/ when it's there
#
# Both make:
#
#  - m1d-*.wasm: the seven boards' firmware, Sovol's Klipper
#    (the backup's: its ~/klipper) as WebAssembly (mcu/build.sh). Three builds:
#    the CAN bridge, the other STM32F407 and the five STM32F103s
#  - klippy.zip, unpacked at / in place of klippy.zip when the
#    M1D boots: its klippy, with its chelper built for Pyodide
#    (build_chelper.sh), the lockstep glue and py/m1d/pyodide; its config,
#    where it has it (/home/sovol/printer_data/config). Add-ons put on the
#    printer since are left out: their config is a link to a folder of
#    their own, so its [include] goes too
#  - Pyodide's numpy wheel in public/pyodide/, checked against its lock
#    file, if it isn't there yet
#
# usage: py/m1d/stage_m1d.sh [BACKUP [WORK]]    (after py/stage.sh)
#   BACKUP: the printer's files as a .tar.gz, from
#           py/m1d/save_m1d.sh sovol@PRINTER
#           (a backup of its whole disk does too: only the same files are
#           taken out of it), or a folder it is unpacked in
#   WORK:   where it is unpacked and built (default build/m1d, without a
#           BACKUP build/m1d-public); another BACKUP than the last one is
#           unpacked and built anew
#   KLIPPER_REPO=...: where to clone the published Klipper from
# Needs arm-none-eabi-gcc (the real builds' dictionaries: the boards' pins
# and constants) and docker (Emscripten).
set -euo pipefail
case ${1:-} in -*) sed -n '2,/^set /p' "$0" | sed '$d'; exit 2 ;; esac
HERE=$(cd "$(dirname "$0")" && pwd)
SIM=$(cd "$HERE/../.." && pwd)
KLIPPER_REPO=${KLIPPER_REPO:-https://github.com/kilnos-labs/klipper-sovol-m1d.git}
KLIPPER_REV=ab815b77f25cb4d6c81a3f7b5c8625f3b4a04cae
BACKUP=
[ -z "${1:-}" ] || BACKUP=$(realpath "$1")
if [ -n "$BACKUP" ]; then W=${2:-$SIM/build/m1d}; else W=${2:-$SIM/build/m1d-public}; fi
OUT=$SIM/src/m1d
[ -z "$BACKUP" ] || OUT=$SIM/public/m1d
mkdir -p "$W" "$OUT"
W=$(realpath "$W")

# The printer's files. root.from has the checksum of the backup they are of
WANT=(home/sovol/klipper home/sovol/printer_data/config home/sovol/mainsail-config
      home/sovol/moonraker-timelapse/klipper_macro home/sovol/patch/.temperature_probe
      usr/local/etc/user_config.ini)
wanted() {      # those of a folder, as a tar
    (cd "$BACKUP" && for p in "${WANT[@]}"; do [ ! -e "$p" ] || tar c --sort=name "$p"; done)
}
if [ -z "$BACKUP" ]; then
    FROM=$KLIPPER_REV
elif [ -d "$BACKUP" ]; then
    FROM=$(wanted | sha256sum)
else
    FROM=$(sha256sum < "$BACKUP")
fi
if [ ! -d "$W/root" ] || [ "$(cat "$W/root.from" 2>/dev/null)" != "$FROM" ]; then
    rm -rf "$W/root.new"
    mkdir "$W/root.new"
    if [ -z "$BACKUP" ]; then
        mkdir -p "$W/root.new/home/sovol"
        git clone -q --no-checkout "$KLIPPER_REPO" "$W/root.new/home/sovol/klipper"
        git -C "$W/root.new/home/sovol/klipper" checkout -q --detach "$KLIPPER_REV"
    elif [ -d "$BACKUP" ]; then
        wanted | tar xi -C "$W/root.new"
    else
        # the names start with ./ or not, as the tar was made
        P=$( (tar tzf "$BACKUP" 2>/dev/null || true) | head -1)
        [[ "$P" == ./* ]] && P=./ || P=
        # (tar complains about the ones that aren't there: checked below)
        tar xzf "$BACKUP" -C "$W/root.new" --no-same-owner "${WANT[@]/#/$P}" || true
    fi
    for p in klipper/klippy klipper/src ${BACKUP:+printer_data/config/printer.cfg}; do
        [ -e "$W/root.new/home/sovol/$p" ] || { echo "no /home/sovol/$p in ${BACKUP:-$KLIPPER_REPO}" >&2; exit 1; }
    done
    # (the last backup's files, and the real builds of its Klipper)
    rm -rf "$W/root.from" "$W/root" "$W/fw"
    mv "$W/root.new" "$W/root"
    echo "$FROM" > "$W/root.from"
fi
mkdir -p "$W/fw"
H=$W/root/home/sovol
# (the save has no history; mcu/build.sh takes the tree's files from git)
if [ ! -e "$H/klipper/.git" ]; then
    git -C "$H/klipper" init -q
    git -C "$H/klipper" add -Af
    git -C "$H/klipper" -c user.name=kiln-sim -c user.email=kiln-sim@localhost -c commit.gpgsign=false \
        commit -q -m "Klipper as saved from the printer"
fi
ln -sfn root/home/sovol/klipper "$W/klipper"

# The real builds, for their config and dictionary: as Sovol builds them (1
# Mbit CAN on PB8/PB9; the bridge's USB on PA11/PA12)
build() {       # NAME CONFIG_LINES...
    local n=$1; shift
    [ -f "$W/fw/$n.dict" ] && return 0
    mkdir -p "$W/fw/$n"
    printf '%s\n' CONFIG_LOW_LEVEL_OPTIONS=y CONFIG_MACH_STM32=y CONFIG_CANBUS_FREQUENCY=1000000 "$@" > "$W/fw/$n/.config"
    make -s -C "$H/klipper" KCONFIG_CONFIG="$W/fw/$n/.config" OUT="$W/fw/$n/out/" olddefconfig > /dev/null
    make -s -C "$H/klipper" KCONFIG_CONFIG="$W/fw/$n/.config" OUT="$W/fw/$n/out/" -j"$(nproc)" > "$W/fw/$n/build.log" 2>&1 \
        || { tail -20 "$W/fw/$n/build.log" >&2; exit 1; }
    cp "$W/fw/$n/.config" "$W/fw/$n.config"
    cp "$W/fw/$n/out/klipper.dict" "$W/fw/$n.dict"
}
build bridge CONFIG_MACH_STM32F407=y CONFIG_STM32_USBCANBUS_PA11_PA12=y CONFIG_STM32_CMENU_CANBUS_PB8_PB9=y
build f407 CONFIG_MACH_STM32F407=y CONFIG_STM32_MMENU_CANBUS_PB8_PB9=y
build f103 CONFIG_MACH_STM32F103=y CONFIG_STM32_MMENU_CANBUS_PB8_PB9=y

# The boards for the page
docker run --rm -u "$(id -u):$(id -g)" -v "$SIM:$SIM" -v "$W:$W" -w "$SIM" -e HOME=/tmp \
    -e M1D="$W" -e DEST="$OUT" emscripten/emsdk:4.0.21 mcu/build.sh m1d-bridge m1d-f407 m1d-f103

# klippy and its config
T=$(mktemp -d "$W/tmp.XXXX")
trap 'rm -rf "${T:?}"' EXIT
mkdir -p "$T/klippy" "$T/home/pyodide" "$T/sys/class/thermal/thermal_zone0" \
    "$T/home/sovol/printer_data/config" "$T/home/sovol/printer_data/gcodes" "$T/home/sovol/printer_data/logs" \
    "$T/usr/local/etc"
# (files only: an add-on's extras are links to its own folder)
(cd "$H/klipper/klippy" && find . -name __pycache__ -prune -o -type f \( -name '*.py' -o -name '*.cfg' \) -print | cpio -pdm --quiet "$T/klippy")
CHELPER_OUT=$W/chelper "$SIM/py/build_chelper.sh" "$H/klipper/klippy"
cp "$W/chelper/c_helper.so" "$T/klippy/chelper/"
cp "$SIM/py/greenlet.py" "$SIM/py/kiln_lockstep.py" "$SIM/py/kiln_shims.py" "$HERE"/pyodide/*.py "$T/home/pyodide/"
echo 45000 > "$T/sys/class/thermal/thermal_zone0/temp"
# (what its Z calibration takes the coil's temperature drift from)
DRIFT=$H/patch/.temperature_probe
[ -n "$BACKUP" ] || DRIFT=$HERE/config/temperature_probe
if [ -f "$DRIFT" ]; then
    mkdir -p "$T/home/sovol/patch"
    cp "$DRIFT" "$T/home/sovol/patch/.temperature_probe"
fi
# (what its klippy reads there, user_config.py; the other .ini files have the
# owner's account)
cp "$W/root/usr/local/etc/user_config.ini" "$T/usr/local/etc/" 2>/dev/null || true
C=$T/home/sovol/printer_data/config
CONFIG=$H/printer_data/config
[ -n "$BACKUP" ] || CONFIG=$T # (none in it: the page brings py/m1d/config)
for f in "$CONFIG"/*.cfg; do
    [ -e "$f" ] || [ -L "$f" ] || continue
    n=${f##*/}
    case $n in printer-[0-9]*) continue ;; esac # (Klipper's own copies)
    if [ -L "$f" ]; then
        # Mainsail's and the timelapse's macros are links into their folders
        t=$(readlink "$f")
        case $t in
            */mainsail-config/*|*/moonraker-timelapse/*) f=$W/root/home/sovol/${t#*/home/sovol/} ;;
            *) continue ;;
        esac
        [ -f "$f" ] || { echo "no $t (its $n) in the backup" >&2; exit 1; }
    fi
    cp "$f" "$C/$n"
done
python3 "$HERE/m1d_config.py" "$C"
rm -f "$OUT/klippy.zip"
(cd "$T" && zip -qr "$OUT/klippy.zip" .)
ls -la "$OUT"

# Pyodide's numpy, which Sovol's modules import
PY=$SIM/public/pyodide
VER=$(jq -r .version "$SIM/node_modules/pyodide/package.json")
f=$(jq -r '.packages.numpy.file_name' "$PY/pyodide-lock.json")
if [ ! -f "$PY/$f" ]; then
    curl -fsSL -o "$T/numpy.whl" "https://cdn.jsdelivr.net/pyodide/v$VER/full/$f"
    echo "$(jq -r '.packages.numpy.sha256' "$PY/pyodide-lock.json")  $T/numpy.whl" | sha256sum -c --quiet
    install -m 644 "$T/numpy.whl" "$PY/$f"
fi
