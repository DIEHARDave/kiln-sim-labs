#ifndef __SIM_TMC5160_H
#define __SIM_TMC5160_H
// The FLSun T1's TMC5160 drivers (sim_tmc5160.c)
#include <stdint.h>

#define TMC5160_DRIVERS 4
extern uint32_t tmc5160_regs[TMC5160_DRIVERS][128];
void tmc5160_setup(int n, uint8_t cs, uint8_t sclk, uint8_t mosi, uint8_t miso);
void tmc5160_step(int n);
int tmc5160_out(uint8_t pin, uint8_t val);
int tmc5160_in(uint8_t pin);

#endif
