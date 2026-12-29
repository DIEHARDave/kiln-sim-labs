// The FLSun T1's stepper drivers in WebAssembly: TMC5160s, each on pins of
// its own that Klipper works as SPI by hand (spi_software.c, mode 3), as
// qemu/hw/arm/kiln_flsun.c has them. sim_delta.c says which pins; on a
// board without them (the V400's) the pins are plain.
//
// A datagram is 40 bits, taken when the chip select rises: the address
// (bit 7: write) and 32 bits of data. The answer, shifted out during the
// next datagram, is the status byte and the register read before, or the
// data written before (Klipper checks every write by it). The registers:
// GSTAT (the reset flag, cleared by writing 1), IOIN (the version), TSTEP
// and DRV_STATUS (standstill, the current's setting, no errors) from the
// steps, MSCNT as sim_delta.c counts it; the rest read back what was
// written.
//
// This file may be distributed under the terms of the GNU GPLv3 license.

#include <string.h> // memset
#include "autoconf.h" // CONFIG_CLOCK_FREQ
#include "sim_tmc5160.h"
#include "wasm_board.h" // wasm_clock64

enum { GSTAT = 0x01, IOIN = 0x04, IHOLD_IRUN = 0x10, TSTEP = 0x12
       , MSCNT = 0x6a, CHOPCONF = 0x6c, DRV_STATUS = 0x6f, PWMCONF = 0x70 };
enum { NONE, CS, SCLK, MOSI, MISO, ROLES };

#define FCLK 12000000. // the driver's own clock

uint32_t tmc5160_regs[TMC5160_DRIVERS][128];
static struct driver {
    uint32_t *regs;
    uint64_t in, out;
    uint64_t last_step, step_interval; // board clock; 0: none yet
    uint32_t reply;
    uint8_t nbits, active, miso;
    uint8_t level[ROLES];
} drivers[TMC5160_DRIVERS];
static struct { uint8_t driver, role; } wires[256];

// Driver n on these pins, as after power on
void
tmc5160_setup(int n, uint8_t cs, uint8_t sclk, uint8_t mosi, uint8_t miso)
{
    struct driver *d = &drivers[n];
    memset(d, 0, sizeof(*d));
    d->regs = tmc5160_regs[n];
    memset(d->regs, 0, sizeof(tmc5160_regs[n]));
    d->regs[GSTAT] = 1;              // reset
    d->regs[CHOPCONF] = 0x10410150;  // TOFF 0: off; MRES 0: 256 microsteps
    d->regs[PWMCONF] = 0xc40c001e;
    d->level[CS] = d->level[SCLK] = d->miso = 1;
    const uint8_t pins[] = { cs, sclk, mosi, miso };
    for (int i = 0; i < 4; i++) {
        wires[pins[i]].driver = n;
        wires[pins[i]].role = CS + i;
    }
}

static uint32_t
microsteps(struct driver *d)
{
    uint32_t mres = (d->regs[CHOPCONF] >> 24) & 0xf;
    return 256 >> (mres > 8 ? 8 : mres);
}

// 2^20 driver clocks without a step
static int
standstill(struct driver *d)
{
    return !d->last_step || (double)(wasm_clock64() - d->last_step)
        > 1048576. / FCLK * CONFIG_CLOCK_FREQ;
}

static uint32_t
get(struct driver *d, uint8_t addr)
{
    int stst = standstill(d);
    switch (addr) {
    case IOIN:
        return 0x30000000;
    case TSTEP: {
        if (stst || !d->step_interval)
            return 0xfffff;
        double t = (double)d->step_interval / CONFIG_CLOCK_FREQ * FCLK
            * microsteps(d) / 256.;
        return t < 1. ? 1 : t > 1048575. ? 0xfffff : (uint32_t)t;
    }
    case DRV_STATUS: {
        uint32_t cur = d->regs[IHOLD_IRUN];
        return (uint32_t)stst << 31 | (stst ? cur & 0x1f : cur >> 8 & 0x1f) << 16;
    }
    }
    return d->regs[addr];
}

static void
datagram(struct driver *d)
{
    uint8_t addr = d->in >> 32 & 0x7f;
    uint32_t data = d->in;
    if (!(d->in >> 39 & 1)) {
        d->reply = get(d, addr);
        return;
    }
    if (addr == GSTAT)
        d->regs[GSTAT] &= ~data;
    else if (addr != MSCNT)
        d->regs[addr] = data;
    d->reply = data;
}

// The driver took a step
void
tmc5160_step(int n)
{
    struct driver *d = &drivers[n];
    uint64_t now = wasm_clock64();
    d->step_interval = d->last_step ? now - d->last_step : 0;
    d->last_step = now;
}

// An output pin written; 1: it is a driver's SPI, not for the host
int
tmc5160_out(uint8_t pin, uint8_t val)
{
    uint8_t role = wires[pin].role;
    if (!role)
        return 0;
    struct driver *d = &drivers[wires[pin].driver];
    int changed = d->level[role] != val;
    d->level[role] = val;
    if (role == CS && changed) {
        if (!val) {
            d->nbits = 0;
            d->in = 0;
            uint8_t status = standstill(d) << 3 | (d->regs[GSTAT] & 3);
            d->out = (uint64_t)status << 32 | d->reply;
        } else {
            if (d->active && d->nbits == 40)
                datagram(d);
            d->miso = 1; // released
        }
        d->active = !val;
    } else if (role == SCLK && changed && d->active) {
        if (!val) {
            // falling: the driver's next bit out
            d->miso = d->nbits < 40 ? d->out >> (39 - d->nbits) & 1 : 1;
        } else {
            d->in = d->in << 1 | d->level[MOSI];
            if (d->nbits < 255)
                d->nbits++;
        }
    }
    return 1;
}

// An input pin's level from a driver, or -1: not its pin
int
tmc5160_in(uint8_t pin)
{
    return wires[pin].role == MISO ? drivers[wires[pin].driver].miso : -1;
}
