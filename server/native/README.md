# A printer on the server: the Sovol M1D

Sovol's M1D has two heads on one gantry, the right one changing between six
docked nozzles, and a six-lane feeder. Its seven boards are on a CAN bus. It
runs here, natively, and not in the tab:

```
QEMU kiln-m1d-mcu ────┐  KILN_BRIDGE=<run>/mcu.kb: the lockstep page in a
QEMU kiln-m1d-main ...┤  file (qemu/hw/arm/kiln_common.c), futex waits
                      │  between the processes
                      ├─ kiln_native.py: Sovol's klippy in lockstep
                      └─ kiln_m1d.py: the CAN bus, can0, and the printer
                                      around the boards
klippy.sock ── Sovol's Moonraker :7125 ── Sovol's nginx site and Mainsail :7187
```

It is the page's lockstep with another host around it: the same glue
(`py/kiln_lockstep.py`) and the same chelper changes, built with gcc
(`py/native/build_chelper_native.sh`). CPython replaces Pyodide, and
`py/native/kiln_native.py` replaces `src/emu/klippyhost.js`.

## Setting it up

You need a backup of an M1D's root file system. None of Sovol's files are in
this repository, and `m1dsetup.sh` leaves them in its own folder.

```
ssh sovol@PRINTER sudo tar cz -C / --one-file-system . > BACKUP.tar.gz
server/native/m1dsetup.sh BACKUP.tar.gz     # once; into ~/kiln-m1d
server/native/m1drun.sh                     # Mainsail on :7187, Moonraker on :7125
server/native/m1drun.sh stop
```

`M1D_DIR` is another folder than `~/kiln-m1d`. The setup needs
`arm-none-eabi-gcc`, gcc, ninja, node, bubblewrap, qemu-user (binfmt) and
docker, and about 10 GB. It builds the boards' firmware from the Klipper source on
the printer, and QEMU with this repository's machines.

The page shows it at `/?engine=emulated&printer=m1d` (the picker's Sovol
M1D): both heads where the boards' steps put them, the docks, the lanes and
the lines each nozzle lays. It follows the control port's trail of the motors
(`GET /path?since=N`) and Sovol's Moonraker, through the page's server
(`/m1d-native/`, `/m1d-moonraker/` and `/m1d-screen/` in `vite.config.ts`).
`KS_M1D_NATIVE`, `KS_M1D_MOONRAKER` and `KS_M1D_SCREEN` set other ports.

Its Moonraker's port is the one in the printer's `moonraker.conf`, 7125, which
is also `server/`'s. To run both on one machine, change it there
(`<folder>/run/root/home/sovol/printer_data/config/moonraker.conf`) and start
with `MOONRAKER_PORT` and `KS_M1D_MOONRAKER` set to the same.

It runs at wall time by default (`PACE=1.0`), as a real printer does.
`PACE=` (empty) runs it as fast as it goes.

## What is in it

- **Boards** (`qemu/hw/arm/kiln_m1d.c`): two STM32F407 and five STM32F103
  with Sovol's Klipper firmware, on an emulated CAN bus. The first F407 is
  the USB-CAN adapter, as on the printer.
- **Host**: Sovol's own klippy, Moonraker, Mainsail and nginx site, with the
  printer's unchanged configuration, in a mount namespace with its paths.
  klippy starts the printer's own programs (`gcode_shell_command`), as on
  the printer.
- **World** (`py/native/kiln_m1d.py`): the gantry's four Z motors, the bed
  probe's coil, the docks and the nozzle lock, and the filament in each
  lane. `GET /state` on the control port (7184) shows it.
  `POST /peripherals` puts filament in or pulls it out
  (`{"lane": 1, "in": false}`; lane 0 is the left head's spool) and takes a
  nozzle out of its dock (`{"dock": 1, "in": false}`). It is kept over a
  restart in `<run dir>/world.json`.
- **Optional boards**: the chamber heater (`chamber_hot.cfg`) isn't fitted at
  first, the feeder is. `POST /peripherals` with
  `{"board": "chamber", "in": true}` (or `"feed"`) puts its cable in or pulls
  it out; klippy looks for them when it starts, so follow it with
  `FIRMWARE_RESTART`. The heater warms the chamber's air, and with it the bed
  and the hotends: 25 to 45 C in about six minutes. Those figures are a
  guess, not measured.
- **Card reader** (`usbreader.py`): the page's readers (`src/emu/pn532.js`)
  on a real tty with a USB port's sysfs entries. A PN532 on a USB-serial
  adapter (`/dev/ttyUSB0`) or a LaneTag Bridge with its scale
  (`/dev/ttyACM0`). None is plugged in at first. On port 7185, `POST /reader`
  takes `{"reader": "bridge"}` (`"pn532"`, `"none"`),
  `{"tag": {"text": "SPOOL:12"}}` (an `"openspool"` object, a dump as
  `"memory"` in hex, `{}` for a blank tag, `null` to take it off) and
  `{"weight": 850}`. `GET /reader` shows them, and a tag the printer wrote.
- **Nozzle calibration** (`_TOOL_LOCATE`): the camera that looks up at a
  nozzle (`nozzlecam.py`, USB 05a3:9230) and the switch a nozzle presses
  (main board, `PE9`). The picture is the photo the printer took of that
  nozzle, from the backup (`<folder>/run/photos/printer`), moved to where the
  emulated nozzle is. Sovol's own scripts and neural net find it there.
  `POST /peripherals` moves a nozzle in its holder
  (`{"nozzle": 3, "offset": [-0.7, 0.4, -0.2]}`, in mm from T0's). On port
  7186, `GET /nozzle.jpg` is the camera's picture now, and `POST /camera`
  takes `{"plugged": false}` or `{"photos": "NAME"}`, another folder of
  photos.
- **Touchscreen** (`m1dpanel.py`, `m1dscreen/`): Sovol's own arm64 programs,
  `sovol_app` and `sovol_ui`, unchanged under `qemu-aarch64` on the printer's
  root file system. They get the panel's drivers: a 480x854 framebuffer, a
  gt9xx touch panel, the backlight's register, and a `libmali.so.0` that draws
  with Mesa. `/screen/` on port 7188 shows it and takes touches (the page's
  Screen card has it as Sovol). It is up about 30 seconds after a start. It
  asks for its first setup once, in a new `<folder>/run/screen-root`.
  `m1drun.sh sh systemctl restart sovol_ui` restarts it.
  Moonraker is the only network it has: `sovol_app` would register the
  printer at Sovol's servers and look for updates there. So its Wi-Fi page
  finds nothing, and it sees no USB sticks.
- **A shell**: `m1drun.sh sh` is one on the emulated printer. `~` is
  `/home/sovol`, and `sudo` and `systemctl restart klipper` or `moonraker`
  work.

Not modeled: the boards' boot loaders (each starts in Klipper's firmware),
and the printer's own Linux: its Wi-Fi, Bluetooth, USB sticks and webcam.
