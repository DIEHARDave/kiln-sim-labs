#ifndef __SIM_SHAKE_H
#define __SIM_SHAKE_H
// How the Creator 5's head shakes (sim_shake.c)

void shake_motor(int ch, double mm, float th, float hz, float rip, float mm_per_rad);
void shake_step(float dt);

#endif // sim_shake.h
