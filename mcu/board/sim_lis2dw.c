// Klipper's MCU code in WebAssembly (kiln-sim mcu/board/): an LIS2DW on the
// board's SPI bus, the Creator 5's toolhead board (SPI1, PA4 its chip
// select). Its registers as Klipper's lis2dw.py and sensor_lis2dw.c use
// them: WHO_AM_I, CTRL_REG1 (0x94: 1600 Hz, 14 bit), the FIFO's control
// and count, the data. It takes a sample every 1/1600 s of the board's
// clock into its 32-entry FIFO while that runs: what the head felt then
// (wasm_lis_push, each with its time: sim_shake.c on the main board
// through src/emu/c5sense.js), all of it LATE_US late, since the page
// brings it over in steps. Always the same: a delay that changed from one
// measurement to the next would turn the ripple's phase.
// An overrun drops the oldest, as the chip's continuous mode does.
//
// Copyright (C) 2026  Hunter Laux
// This file may be distributed under the terms of the GNU GPLv3 license.

#include <stdint.h>
#include "autoconf.h" // CONFIG_CLOCK_FREQ
#include "sim_lis2dw.h"

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#define EXPORT EMSCRIPTEN_KEEPALIVE
#else
#define EXPORT
#endif

uint64_t wasm_clock64(void); // timer.c

#define R_WHO_AM_I 0x0F
#define R_CTRL1 0x20
#define R_OUT_X 0x28
#define R_FIFO_CTRL 0x2E
#define R_FIFO_SAMPLES 0x2F
#define ODR 1600
#define FIFO_N 32
#define WAIT_N 128
#define LATE_US 6000

static uint8_t regs[64] = { [R_WHO_AM_I] = 0x44 };
static int16_t fifo[FIFO_N][3], wait_q[WAIT_N][3];
static int64_t wait_t[WAIT_N]; // when it was felt, the board's clock
static uint8_t fifo_head, fifo_count, overrun, wait_head, wait_count;
static int16_t now[3] = { 0, 2048, 0 }; // at rest: 1 g along the chip's Y
static uint64_t next_sample;            // the clock at the next sample (0: not sampling)

// Is it sampling? (the host queues samples only then)
EXPORT int
wasm_lis_on(void)
{
    return (regs[R_CTRL1] & 0xF0) && (regs[R_FIFO_CTRL] & 0xE0);
}

// What the head felt `age` us ago, in the chip's own counts (left justified,
// 14 bit); in order
EXPORT void
wasm_lis_push(int x, int y, int z, double age)
{
    if (wait_count == WAIT_N) {
        wait_head = (wait_head + 1) % WAIT_N;
        wait_count--;
    }
    int at = (wait_head + wait_count++) % WAIT_N;
    int16_t *s = wait_q[at];
    wait_t[at] = (int64_t)wasm_clock64() - (int64_t)(age * (CONFIG_CLOCK_FREQ / 1000000));
    s[0] = x;
    s[1] = y;
    s[2] = z;
}

// What the chip feels at clock t, into now[]
static void
feel(int64_t t)
{
    t -= (int64_t)LATE_US * (CONFIG_CLOCK_FREQ / 1000000);
    while (wait_count > 1 && wait_t[(wait_head + 1) % WAIT_N] <= t) {
        wait_head = (wait_head + 1) % WAIT_N;
        wait_count--;
    }
    if (!wait_count || wait_t[wait_head] > t)
        return; // nothing from then: as before
    int a = wait_head, b = (wait_head + 1) % WAIT_N;
    double f = 0;
    if (wait_count > 1 && wait_t[b] > wait_t[a])
        f = (double)(t - wait_t[a]) / (wait_t[b] - wait_t[a]);
    for (int i = 0; i < 3; i++)
        now[i] = (int16_t)(wait_q[a][i] + (f ? f * (wait_q[b][i] - wait_q[a][i]) : 0)) & ~3;
}

static void
catch_up(void)
{
    if (!wasm_lis_on()) {
        next_sample = 0;
        return;
    }
    uint64_t t = wasm_clock64(), step = CONFIG_CLOCK_FREQ / ODR;
    if (!next_sample)
        next_sample = t + step;
    while (next_sample <= t) {
        feel(next_sample);
        if (fifo_count == FIFO_N) {
            fifo_head = (fifo_head + 1) % FIFO_N;
            fifo_count--;
            overrun = 1;
        }
        for (int i = 0; i < 3; i++)
            fifo[(fifo_head + fifo_count) % FIFO_N][i] = now[i];
        fifo_count++;
        next_sample += step;
    }
}

static uint8_t
read_byte(uint8_t *reg)
{
    uint8_t r = *reg, v;
    if (r == R_FIFO_SAMPLES) {
        v = fifo_count | (overrun ? 0x40 : 0);
        overrun = 0;
    } else if (r >= R_OUT_X && r < R_OUT_X + 6) {
        int16_t s = fifo_count ? fifo[fifo_head][(r - R_OUT_X) / 2] : now[(r - R_OUT_X) / 2];
        v = (r & 1) ? (uint16_t)s >> 8 : (uint8_t)s;
        if (r == R_OUT_X + 5) {
            // the sample read: the next one, the address back at the first
            if (fifo_count) {
                fifo_head = (fifo_head + 1) % FIFO_N;
                fifo_count--;
            }
            *reg = R_OUT_X;
            return v;
        }
    } else {
        v = regs[r & 0x3F];
    }
    *reg = r + 1;
    return v;
}

// One SPI transfer with the chip selected: its first byte the address (bit
// 7: read), the rest data, the address counting up
void
lis2dw_spi(uint8_t receive_data, uint8_t len, uint8_t *data)
{
    if (!len)
        return;
    catch_up();
    uint8_t reg = data[0] & 0x3F;
    int read = data[0] & 0x80;
    if (receive_data)
        data[0] = 0;
    for (uint8_t i = 1; i < len; i++) {
        if (read) {
            uint8_t v = read_byte(&reg);
            if (receive_data)
                data[i] = v;
            continue;
        }
        if (reg != R_WHO_AM_I && reg != R_FIFO_SAMPLES && (reg < R_OUT_X || reg > R_OUT_X + 5))
            regs[reg] = data[i];
        if (reg == R_FIFO_CTRL || reg == R_CTRL1) {
            next_sample = 0;
            if (!(regs[R_FIFO_CTRL] & 0xE0))
                fifo_count = wait_count = overrun = 0; // bypass empties the FIFO
        }
        reg++;
    }
}
