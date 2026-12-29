#ifndef __SIM_LDC1612_H
#define __SIM_LDC1612_H
// The LDC1612 on a board's I2C bus (sim_ldc1612.c)
#include <stdint.h>

#define LDC1612_ADDR 0x2a

int ldc1612_i2c_write(uint8_t addr, uint8_t len, const uint8_t *w);
int ldc1612_i2c_read(uint8_t addr, uint8_t reg_len, const uint8_t *reg
                     , uint8_t len, uint8_t *out);

#endif
