// The Sovol M1D's bed probe in WebAssembly: an LDC1612 on its toolhead's
// I2C bus (0x2a), as Klipper's sensor_ldc1612.c and ldc1612.py use it. The
// coil's frequency comes from the host, which knows how far the bed is
// (wasm_set_freq); the chip converts it at the rate it is set to. No
// frequency set: no chip on the bus. Its registers and its noise as
// qemu/hw/arm/kiln_m1d.c has them.
//
// This file may be distributed under the terms of the GNU GPLv3 license.

#include <math.h> // lround
#include <string.h> // memset
#include "autoconf.h" // CONFIG_CLOCK_FREQ
#include "i2ccmds.h" // I2C_BUS_SUCCESS
#include "sched.h" // DECL_INIT
#include "sim_ldc1612.h"
#include "wasm_board.h" // wasm_clock64

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#define EXPORT EMSCRIPTEN_KEEPALIVE
#else
#define EXPORT
#endif

#define FREF 12000000.0 // its reference clock
#define NOISE_HZ 20.0   // a conversion's noise (sigma): a guess

enum { DATA0_MSB = 0x00, DATA0_LSB = 0x01, RCOUNT0 = 0x08, SETTLECOUNT0 = 0x10,
       STATUS = 0x18, CONFIG = 0x1a, DRIVE_CURRENT0 = 0x1e,
       MANUFACTURER_ID = 0x7e, DEVICE_ID = 0x7f };

static struct {
    uint16_t reg[256];
    uint8_t ptr, ready;
    uint64_t next; // the running conversion's end (0: asleep)
    uint32_t data, seed;
    double hz;
} ldc = { .seed = 1 };

EXPORT void
wasm_set_freq(double hz)
{
    ldc.hz = hz;
}

void
ldc1612_init(void)
{
    memset(ldc.reg, 0, sizeof(ldc.reg));
    ldc.reg[CONFIG] = 0x2801; // asleep
    ldc.reg[MANUFACTURER_ID] = 0x5449;
    ldc.reg[DEVICE_ID] = 0x3055;
}
DECL_INIT(ldc1612_init);

// About a normal deviate, the same series each run. Never two equal
// samples, as from the chip: Sovol's touch probing (sensor_ldc1612.c
// check_home) skips a sample equal to the last, so it would never see a
// noiseless coil stop
static double
noise(void)
{
    double sum = 0;
    for (int i = 0; i < 12; i++) {
        ldc.seed = ldc.seed * 1664525 + 1013904223;
        sum += (ldc.seed >> 8) / 16777216.0;
    }
    return sum - 6.0;
}

static void
run(void)
{
    if (ldc.reg[CONFIG] & (1 << 13)) {
        ldc.next = 0;
        return;
    }
    const double tick = CONFIG_CLOCK_FREQ / FREF; // of the chip's clock
    uint64_t now = wasm_clock64();
    uint32_t count = ldc.reg[RCOUNT0] > 5 ? ldc.reg[RCOUNT0] : 5;
    uint64_t period = (uint64_t)(count * 16 * tick);
    if (!ldc.next)
        ldc.next = now + (uint64_t)(ldc.reg[SETTLECOUNT0] * 16 * tick) + period;
    if (now >= ldc.next) {
        ldc.next += ((now - ldc.next) / period + 1) * period;
        ldc.data = (uint32_t)lround((ldc.hz + NOISE_HZ * noise())
                                    / FREF * (1 << 28)) & 0x0fffffff;
        ldc.ready = 1;
    }
}

int
ldc1612_i2c_write(uint8_t addr, uint8_t len, const uint8_t *w)
{
    if (addr != LDC1612_ADDR || !ldc.hz)
        return I2C_BUS_NACK;
    if (!len)
        return I2C_BUS_SUCCESS;
    ldc.ptr = w[0];
    if (len >= 3 && ldc.ptr < MANUFACTURER_ID)
        ldc.reg[ldc.ptr] = w[1] << 8 | w[2];
    return I2C_BUS_SUCCESS;
}

int
ldc1612_i2c_read(uint8_t addr, uint8_t reg_len, const uint8_t *reg
                 , uint8_t len, uint8_t *out)
{
    if (addr != LDC1612_ADDR || !ldc.hz)
        return I2C_BUS_NACK;
    if (reg_len)
        ldc.ptr = reg[0];
    run();
    uint16_t v = ldc.reg[ldc.ptr];
    if (ldc.ptr == DATA0_MSB) {
        // the low half latches with the high one
        ldc.reg[DATA0_LSB] = ldc.data;
        v = ldc.data >> 16;
        ldc.ready = 0;
    } else if (ldc.ptr == STATUS) {
        v = ldc.ready ? 0x0048 : 0; // DRDY, UNREADCONV0
    } else if (ldc.ptr == DRIVE_CURRENT0) {
        v = (v & 0xf800) | (15 << 6); // the drive current it found itself
    }
    for (int i = 0; i < len; i++)
        out[i] = i & 1 ? v : v >> 8;
    return I2C_BUS_SUCCESS;
}
