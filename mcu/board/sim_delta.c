// An FLSun delta around its mainboard, in WebAssembly: the step pulses move
// three carriages and the extruder through the drivers, the tower
// endstops close at the top, and the probe closes when the nozzle gets down
// to its trigger height, at the step that does it (as
// qemu/hw/arm/kiln_flsun.c). It is on the board's side and not in
// src/emu/deltaworld.js because a delta homes three towers by three
// switches: seen only every lockstep step (2 ms), each would close up to
// 0.08 mm late, and the bed would lie tilted.
//
// The printer comes from the host (wasm_delta: src/emu/deltaworld.js has
// the T1's and the V400's numbers). A carriage's height is measured as
// Klipper's delta measures it: with all three at height h, the nozzle (over
// the bed's center) is at h - sqrt(arm^2 - radius^2).
//
// This file may be distributed under the terms of the GNU GPLv3 license.

#include <math.h> // sqrt
#include "sim_delta.h"
#include "sim_tmc5160.h"
#include "sim_tmcuart.h" // tmcuart_regs

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#define EXPORT EMSCRIPTEN_KEEPALIVE
#else
#define EXPORT
#endif

void wasm_set_input(int pin, int v); // gpio.c

enum { GCONF = 0x00, MSCNT = 0x6a, CHOPCONF = 0x6c };
enum { NONE, STEP, DIR, ENABLE };
enum { TMC5160 = 0, TMC2209 = 1 };

// What the host sends, all doubles, in this order (deltaworld.js spec())
struct spec {
    double radius, arm, angle[3];
    double top;           // a carriage's height at its endstop
    double start;         // the carriages at power on
    double probe_z;       // the nozzle's z when the probe closes
    struct {
        double step, dir, enable;    // pins
        double up;                   // the dir pin's level for up (forward)
        double rotation;             // mm a motor turn
        double cs, sclk, mosi, miso; // a TMC5160's pins, or in cs a TMC2209's
    } axis[4];            // the towers, the extruder
    double endstop[3];    // pins, closed: high
    double probe;         // pin, closed: low
    double driver;        // TMC5160 or TMC2209
};

static struct spec printer;
static double pos[4];     // the carriages' heights, the filament moved (mm)
static double tower[3][2];
static int there;
static struct { uint8_t axis, role; } wires[256];
static struct { uint8_t step, dir, enable; uint32_t *regs; } axes[4];

// The nozzle's height: where three spheres of the arms' length around the
// carriages meet, the lower point (Klipper's mathutil.trilateration).
// Out of reach: above everything
static double
nozzle_z(void)
{
    double s21[3], s31[3], ex[3], ey[3];
    for (int k = 0; k < 3; k++) {
        s21[k] = (k < 2 ? tower[1][k] - tower[0][k] : pos[1] - pos[0]);
        s31[k] = (k < 2 ? tower[2][k] - tower[0][k] : pos[2] - pos[0]);
    }
    double d = sqrt(s21[0] * s21[0] + s21[1] * s21[1] + s21[2] * s21[2]);
    double i = 0, j = 0, ny = 0;
    for (int k = 0; k < 3; k++) {
        ex[k] = s21[k] / d;
        i += ex[k] * s31[k];
    }
    for (int k = 0; k < 3; k++) {
        ey[k] = s31[k] - i * ex[k];
        ny += ey[k] * ey[k];
    }
    ny = sqrt(ny);
    for (int k = 0; k < 3; k++) {
        ey[k] /= ny;
        j += ey[k] * s31[k];
    }
    double ez = ex[0] * ey[1] - ex[1] * ey[0];
    double x = d / 2; // equal arms
    double y = (i * i + j * j) / (2 * j) - i * x / j;
    double z2 = printer.arm * printer.arm - x * x - y * y;
    if (z2 < 0)
        return 1e9;
    double z = ez > 0 ? -sqrt(z2) : sqrt(z2);
    return pos[0] + x * ex[2] + y * ey[2] + z * ez;
}

// The switches, where everything now is
EXPORT void
wasm_delta_switches(void)
{
    for (int t = 0; t < 3; t++)
        wasm_set_input(printer.endstop[t], pos[t] >= printer.top);
    wasm_set_input(printer.probe, nozzle_z() > printer.probe_z);
}

// The board is this printer's, as at power on
EXPORT void
wasm_delta(const struct spec *spec)
{
    printer = *spec;
    for (int a = 0; a < 4; a++) {
        const uint8_t pins[] = { printer.axis[a].step, printer.axis[a].dir
                                 , printer.axis[a].enable };
        for (int i = 0; i < 3; i++) {
            wires[pins[i]].axis = a;
            wires[pins[i]].role = STEP + i;
        }
        if (printer.driver == TMC5160) {
            tmc5160_setup(a, printer.axis[a].cs, printer.axis[a].sclk
                          , printer.axis[a].mosi, printer.axis[a].miso);
            axes[a].regs = tmc5160_regs[a];
        }
        pos[a] = a < 3 ? printer.start : 0.;
    }
    for (int t = 0; t < 3; t++) {
        tower[t][0] = cos(printer.angle[t] * M_PI / 180.) * printer.radius;
        tower[t][1] = sin(printer.angle[t] * M_PI / 180.) * printer.radius;
    }
    there = 1;
    wasm_delta_switches();
}

// Where the carriages are and the filament moved (4 doubles), and the
// TMC5160s' registers (4 x 128 words): the host reads them, and puts them
// back after a reset of the board, which moves no carriage and leaves the
// drivers, with their own supply, as they were
EXPORT double *wasm_delta_axes(void) { return pos; }
EXPORT uint32_t *wasm_delta_drivers(void) { return tmc5160_regs[0]; }

static void
step(int a, uint8_t val)
{
    // (a TMC2209's: once Klipper has set its UART up)
    if (!axes[a].regs)
        axes[a].regs = tmcuart_regs(printer.axis[a].cs);
    uint32_t *regs = axes[a].regs;
    if (!regs)
        return;
    uint32_t chop = regs[CHOPCONF];
    // with DEDGE both edges step; enabled: the pin low and TOFF set
    if ((!val && !(chop >> 29 & 1)) || axes[a].enable || !(chop & 0xf))
        return;
    uint32_t mres = chop >> 24 & 0xf, usteps = 256 >> (mres > 8 ? 8 : mres);
    if (printer.driver == TMC2209 && !(regs[GCONF] >> 7 & 1))
        usteps = 8; // mstep_reg_select 0: as its MS pins say
    double mm = printer.axis[a].rotation / (200. * usteps);
    pos[a] += axes[a].dir == printer.axis[a].up ? mm : -mm;
    // (its dir pin low counts up: Klipper checks the phase it is at so)
    uint32_t by = 256 / usteps;
    regs[MSCNT] = (regs[MSCNT] + (axes[a].dir ? -by : by)) & 1023;
    if (printer.driver == TMC5160)
        tmc5160_step(a);
    if (a < 3)
        wasm_delta_switches();
}

// An output pin written; 1: a step or a driver's SPI, not for the host (it
// asks for the positions)
int
delta_out(uint8_t pin, uint8_t val)
{
    if (!there)
        return 0;
    int a = wires[pin].axis;
    switch (wires[pin].role) {
    case STEP:
        if (axes[a].step != val) {
            axes[a].step = val;
            step(a, val);
        }
        return 1;
    case DIR:
        axes[a].dir = val;
        return 0;
    case ENABLE:
        axes[a].enable = val;
        return 0;
    }
    return tmc5160_out(pin, val);
}

// An input pin's level from a driver, or -1: not its pin
int
delta_in(uint8_t pin)
{
    return there ? tmc5160_in(pin) : -1;
}
