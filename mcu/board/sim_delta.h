#ifndef __SIM_DELTA_H
#define __SIM_DELTA_H
// An FLSun delta around its mainboard (sim_delta.c)
#include <stdint.h>

int delta_out(uint8_t pin, uint8_t val);
int delta_in(uint8_t pin);

#endif
