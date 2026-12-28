#ifndef __SIM_LIS2DW_SW_H
#define __SIM_LIS2DW_SW_H
// The LIS2DW on a board's pins (sim_lis2dw_sw.c)
#include <stdint.h>

int lis2dw_out(uint8_t pin, uint8_t val);
int lis2dw_in(uint8_t pin);

#endif
