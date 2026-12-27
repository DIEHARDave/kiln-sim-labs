#ifndef __SIM_LIS2DW_H
#define __SIM_LIS2DW_H
// The LIS2DW on a board's pins (sim_lis2dw.c)
#include <stdint.h>

int lis2dw_out(uint8_t pin, uint8_t val);
int lis2dw_in(uint8_t pin);

#endif
