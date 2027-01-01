# Failure modes

What has gone wrong on real printers or in the simulator, what Kiln OS should do about it, and
the test that breaks the simulated printer that way. Seen something new? Add a row, with "none
yet" as its test until there is one. `tests/failuremodes.test.mjs` checks that every test named
here exists and that every fault the simulator can inject is listed.

Run them: `node --experimental-wasm-jspi mcu/test/faults.mjs [part ...]` (what breaks),
`mcu/test/calibrate.mjs [part ...]` (the calibrations and what spoils them) and `npm run test:heads`
(what every printer with several heads must do: the Creator 5 and the Sovol M1D).

**Seen**: *printer* (on a real one), *sim* (found by the simulator first), *expected* (not seen,
but it will happen). A test name is `file: part`.

## Creator 5: nozzle, heaters, sensors

| What breaks | Seen | What should happen | Test | Fault |
|---|---|---|---|---|
| The nozzle is out, or not pushed in all the way. On this printer the thermistor is part of the nozzle, so its reading goes too | printer | Shutdown within about 2 s; the message names the tool and says to seat its nozzle | faults: nozzle-out | `nozzleOut` |
| The same with nothing heating | expected | The same message | faults: nozzle-out-idle | `nozzleOut` |
| A thermistor's wire breaks while heating | expected | Heaters off within seconds. It looks the same as a missing nozzle, so the message says that | heads: sensor-open | `sensorOpen` |
| A thermistor reads the air, not the block | expected | "Not heating at expected rate", about 25 s; the nozzle stays under 200 °C | heads: sensor-loose | `sensorLoose` |
| A hotend's heater is dead | expected | "Not heating at expected rate", about 25 s | heads: heater-dead | `heaterDead` |
| The bed's heater is dead | expected | The same, about 65 s | heads: bed-dead | `heaterDead` |
| A hotend's heater switch is stuck on | expected | Shutdown at `max_temp` (330 °C), then the hotends' supply goes off and it cools. From 200 °C that takes about 40 s. Klipper's own behavior, kept as it is | heads: heater-stuck | `heaterStuck` |

## Creator 5: tools and carriage

| What breaks | Seen | What should happen | Test | Fault |
|---|---|---|---|---|
| A tool is missing from its dock | expected | Homing Z is refused and names the tool; the carriage hits nothing | faults: missing-tool | `missing` |
| Somebody takes a toolhead off its dock, or pulls its nozzle out | expected | The printer notices and names the tool; put back, it goes on | faults: hands | `missing`, `nozzleOut` |
| The grip closes but takes no tool | expected | The tool change stops, nothing is hit | faults: no-grip | `noGrip` |
| The carriage was off and homes a little elsewhere | printer | The bowl shows it; the docks are corrected and checked before any tool is picked up | calibrate: moved | `carriage` |
| The carriage homes elsewhere, seen by the bowl alone | printer | The bowl reads the shift within 0.05 mm | calibrate: carriage | `carriage` |
| A tool sits loose in the lock (lines beside where they should be) | printer | A firmer grip; X/Y repeats | none yet | |
| The head comes too close to a docked tool's lever | printer | The path is refused | none yet | |
| A tool falls off during a print | expected | The print pauses | none yet | |

## Printers with several heads: a change that fails in a print

On the Creator 5 and the Sovol M1D (stock Klipper with Kiln's shared code, simulator only).

| What breaks | Seen | What should happen | Test | Fault |
|---|---|---|---|---|
| The head isn't held | expected | The print pauses, the nozzles go off, the bed stays warm; put right, RESUME changes and goes on | heads: resume-not-held | `noGrip` |
| The next head is gone | expected | The same | heads: resume-gone | `missing` |
| Somebody changes heads by hand before RESUME | expected | RESUME still goes on with the print's head, place and modes | heads: resume-by-hand | `noGrip` |
| The same with another head hot | expected | The same | heads: resume-by-hand-hot | `missing` |
| RESUME while it is still broken | expected | An error, the print stays paused, the bed warm | heads: resume-still-broken | `noGrip` |
| Paused, another head picked up by hand, RESUME | sim | RESUME refuses until the print's head is back; never on with the wrong one | heads: pause-by-hand | |
| A head whose nozzle height was never measured | sim | It isn't let near the bed | heads: unknown-height | |
| A move below the bed, or Z homed again with another head on | sim | Refused, or Z still right | heads: nozzle-over-bed | |
| The print is canceled instead | expected | No head moves (it may be in a dock) | heads: cancel | `noGrip` |

## Creator 5: calibration

| What breaks | Seen | What should happen | Test | Fault |
|---|---|---|---|---|
| The build plate is still on for the bowl | expected | The pin meets it and the run stops | calibrate: bowl | |
| Filament on a nozzle's tip | printer | That tool reads too long by as much; the page asks for clean nozzles | calibrate: dirty | `dirty` |
| Plastic on a nozzle's side, sometimes too small to see | printer | The bowl's rim touches are off a circle: that tool is refused; Kiln OS v1.3.1 offers to clean it and go on. With plastic on the tip too, the height gives it away first | calibrate: smear | `side`; with `dirty`, on the page: Toolheads, Make the nozzle dirty |
| The bowl's sensor hasn't settled after a firm touch | sim | The next touch waits up to 8 s | calibrate: guided | |
| Loose belts | printer | The input shaper finds a clearly lower frequency | calibrate: belts | `belts` |
| The ripple calibration refuses the motors as shipped | sim | It runs, below the speed the loop closes at | calibrate: ripple | |
| Something disturbs the ripple calibration | expected | It says how much ripple went and offers to measure again; a correction that measured worse isn't kept | none yet | |

## Creator 5: filament

| What breaks | Seen | What should happen | Test | Fault |
|---|---|---|---|---|
| A filament change by hand: cut, pulled out, the new one pushed in | printer | The switch notices; Load purges until the old color is gone | faults: filament-change | |
| A clog or a tangle: the motor turns, the strand doesn't | printer | The print pauses within about 50 mm and says which tool | faults: filament-stuck | `stuck` |
| The spool runs out | expected | It prints what is left in the tube, then pauses | faults: filament-runout | `runout` |
| A partly clogged nozzle: thin lines that roll up into blobs, looking like too much plastic | printer | Nothing notices it today | none yet | |

## AD5X

| What breaks | Seen | What should happen | Test | Fault |
|---|---|---|---|---|
| A spool runs out in a print | printer | It prints until the toolhead is dry, then feeds from the IFS | ad5x-runout: (needs a Happy Hare build) | |
| A strand jams in the IFS feeder | printer | The load stops and names the slot | none yet | |
| A strand moves that isn't in use | printer | The print pauses | none yet | |
| The IFS drivers reset in a print | printer | Shutdown; nothing says "cable or supply" yet | none yet | |
| The Wi-Fi chip stops answering | printer | The print goes on; Wi-Fi comes back by itself | none yet | |
| A Z offset far out of range from a calibration page | printer | Refused beyond ±1 mm | none yet | |

## Any printer

| What breaks | Seen | What should happen | Test | Fault |
|---|---|---|---|---|
| The power goes off in a print | printer | The print can go on, without homing into the part | none yet | |
| A wait shorter than the simulator's clock can resolve | sim | The printer's time goes on (simulator only): whole prints, one after another | prints: (three prints, the AD5X) | |

## Open

- **The X motor falls back to open loop once** in `mcu/test/printer.mjs --foc` ("tracker speed off the
  commanded", at about 110 mm/s while slowing), so that check fails; it recovers, with no stall and no
  lost position. Not known whether the motor model or Kiln's control is at fault. The default mode
  (ideal motors) passes.

## Settled

- **The ripple calibration went wrong in one simulator run of ten** (2026-12-28): the simulator, not
  Kiln. A board can be a 2 ms step ahead of klippy's time, so Klipper lined the boards' clocks up
  wrongly by up to that, differently each time, and the accelerometer's waves came out turned. The
  boards' clock answers now carry their own time; 40 runs of 40 are fine since.
- **A stuck heater switch** stays with Klipper's own limit (`max_temp`).
