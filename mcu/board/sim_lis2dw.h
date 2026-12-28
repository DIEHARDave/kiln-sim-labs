#ifndef __SIM_LIS2DW_H
#define __SIM_LIS2DW_H
// The LIS2DW on the board's SPI bus (sim_lis2dw.c)

#include <stdint.h>

void lis2dw_spi(uint8_t receive_data, uint8_t len, uint8_t *data);

#endif // sim_lis2dw.h
