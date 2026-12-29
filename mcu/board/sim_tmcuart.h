#ifndef __SIM_TMCUART_H
#define __SIM_TMCUART_H
// The TMC2209 stand-in (tmcuart.c), for the board's other models
#include <stdint.h>

uint32_t *tmcuart_regs(uint8_t pin);

#endif
