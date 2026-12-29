// The Sovol M1D's accelerometers in WebAssembly: a LIS2DW on pins that
// Klipper works as SPI by hand (spi_software.c, mode 3), PB12 to PB15 on
// both toolheads. Its registers, and a FIFO that is always full of the
// same sample, 1 g downwards (as qemu/hw/arm/kiln_m1d.c). The host says
// which boards have one (wasm_lis2dw): on the others the pins are plain.
//
// This file may be distributed under the terms of the GNU GPLv3 license.

#include "sim_lis2dw_sw.h"

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#define EXPORT EMSCRIPTEN_KEEPALIVE
#else
#define EXPORT
#endif

#define PB(n) (16 + (n))
enum { CS = PB(12), SCLK = PB(13), MISO = PB(14), MOSI = PB(15) };

static struct {
    uint8_t reg[64];
    uint8_t in, out, addr, read, miso, cs, clk, mosi;
    uint32_t nbits;
} acc = { .cs = 1, .clk = 1 };
static uint8_t there;

EXPORT void
wasm_lis2dw(int on)
{
    there = on;
}

static uint8_t
get(uint8_t a)
{
    switch (a) {
    case 0x0f: return 0x44;      // WHO_AM_I
    case 0x2f: return 0x80 | 32; // FIFO_SAMPLES: over the threshold, full
    case 0x2c: return 0x00;      // OUT_Z: 1 g at 16 g full scale
    case 0x2d: return 0x08;
    }
    return a >= 0x28 && a < 0x2e ? 0 : acc.reg[a & 63];
}

// An output pin written; 1: it is the chip's
int
lis2dw_out(uint8_t pin, uint8_t val)
{
    if (!there || pin < CS || pin > MOSI)
        return 0;
    if (pin == MOSI) {
        acc.mosi = val;
    } else if (pin == CS) {
        if (acc.cs != val) {
            acc.nbits = 0;
            acc.miso = 0;
        }
        acc.cs = val;
    } else if (pin == SCLK && acc.clk != val) {
        acc.clk = val;
        if (acc.cs)
            return 1;
        if (!val) {
            // falling: the chip's next bit out
            int bit = acc.nbits % 8;
            if (!bit && acc.nbits >= 8) {
                acc.out = acc.read ? get(acc.addr) : 0;
                // a burst runs round the six output registers
                acc.addr = acc.addr == 0x2d ? 0x28 : (acc.addr + 1) & 63;
            }
            acc.miso = acc.nbits >= 8 && (acc.out >> (7 - bit)) & 1;
        } else {
            acc.in = acc.in << 1 | acc.mosi;
            if (!(++acc.nbits % 8)) {
                if (acc.nbits == 8) {
                    acc.read = acc.in & 0x80;
                    acc.addr = acc.in & 63;
                } else if (!acc.read) {
                    acc.reg[(acc.addr - 1) & 63] = acc.in;
                }
            }
        }
    }
    return 1;
}

// An input pin's level from the chip, or -1: not its pin
int
lis2dw_in(uint8_t pin)
{
    return there && pin == MISO ? acc.miso : -1;
}
