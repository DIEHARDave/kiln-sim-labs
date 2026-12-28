// Klipper's MCU code in WebAssembly: how the Creator 5's head shakes, for
// its accelerometer (sim_lis2dw.c on the toolhead board). The ideal motors
// (sim_demo.c) say every control period where each is commanded, its
// electrical angle and speed, and the ripple correction Kiln's glue adds.
//
//  - A motor doesn't turn quite evenly: its own ripple, harmonics 1-8 of the
//    electrical angle by speed and direction (wasm_shake_ripple: the
//    opposite of what Kiln's shipped corrections cancel, and a little of its
//    own), is added to the correction. A right correction leaves nothing.
//  - The head hangs on its belts: a mass on a damped spring behind the
//    motors, per axis (wasm_shake_axis: the frequency the printer's input
//    shaper found). A part of the ripple gets past the spring.
//
// What the head feels, X and Y in mm/s^2, goes into a ring, a sample per
// control period; the page takes it from there to the chip.
//
// Copyright (C) 2026  Hunter Laux
// This file may be distributed under the terms of the GNU GPLv3 license.

#include <math.h>
#include <stdint.h>
#include "sim_shake.h"

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#define EXPORT EMSCRIPTEN_KEEPALIVE
#else
#define EXPORT
#endif

#define HARMONICS 8
#define KNOTS 8
#define RING 512
#define SUBSTEPS 4
#define RIGID 0.25f // of the ripple's acceleration, straight to the head

static struct {
    uint8_t n[HARMONICS][2];
    float hz[HARMONICS][2][KNOTS], c[HARMONICS][2][KNOTS], s[HARMONICS][2][KNOTS];
    double at;       // mm, commanded
    float off, off1, off2; // mm, ripple now and the two periods before
    float mm_per_rad; // along the belt per electrical rad
} motor[2];

static struct {
    double x, v, xm1; // the head, and the motors' position a period before
    float w, z;      // rad/s, damping ratio
    uint8_t set;
} axis[2] = { { .w = 345.6f, .z = 0.09f }, { .w = 345.6f, .z = 0.09f } };

static float ring[RING][2];
static uint32_t head, tail;

EXPORT void
wasm_shake_ripple(int ch, int k, int dir, int i, double hz, double c, double s)
{
    if (ch < 0 || ch > 1 || k < 1 || k > HARMONICS || i < 0 || i >= KNOTS)
        return;
    k--;
    dir = !!dir;
    motor[ch].hz[k][dir][i] = hz;
    motor[ch].c[k][dir][i] = c;
    motor[ch].s[k][dir][i] = s;
    motor[ch].n[k][dir] = i + 1;
}

EXPORT void
wasm_shake_axis(int a, double hz, double damping)
{
    if (a < 0 || a > 1)
        return;
    axis[a].w = (float)(hz * 6.283185307179586);
    axis[a].z = (float)damping;
}

static float
knot(const float *hz, const float *v, int n, float f)
{
    if (f <= hz[0])
        return v[0];
    for (int i = 1; i < n; i++)
        if (f <= hz[i])
            return v[i - 1] + (v[i] - v[i - 1]) * (f - hz[i - 1]) / (hz[i] - hz[i - 1]);
    return v[n - 1];
}

// A motor this period: where it is commanded (mm along its belt), its
// electrical angle, frequency (signed) and the correction in it (rad
// electrical), and the belt's mm per electrical rad
void
shake_motor(int ch, double mm, float th, float hz, float rip, float mm_per_rad)
{
    if (ch < 0 || ch > 1)
        return;
    int d = hz < 0;
    float f = hz < 0 ? -hz : hz, own = 0;
    for (int k = 0; k < HARMONICS; k++) {
        int n = motor[ch].n[k][d];
        if (n)
            own += knot(motor[ch].hz[k][d], motor[ch].c[k][d], n, f) * cosf((k + 1) * th)
                + knot(motor[ch].hz[k][d], motor[ch].s[k][d], n, f) * sinf((k + 1) * th);
    }
    motor[ch].at = mm;
    motor[ch].off = (own + rip) * mm_per_rad;
}

// The head for one control period, after both motors
void
shake_step(float dt)
{
    // CoreXY: x = (a + b) / 2, y = (a - b) / 2
    double a = motor[0].at + motor[0].off, b = motor[1].at + motor[1].off;
    float ra = motor[0].off - 2 * motor[0].off1 + motor[0].off2;
    float rb = motor[1].off - 2 * motor[1].off1 + motor[1].off2;
    float out[2];
    for (int i = 0; i < 2; i++) {
        double xm = i ? (a - b) / 2 : (a + b) / 2;
        float rigid = (i ? ra - rb : ra + rb) / 2 / (dt * dt) * RIGID;
        if (!axis[i].set) {
            axis[i].x = axis[i].xm1 = xm;
            axis[i].set = 1;
        }
        double vm = (xm - axis[i].xm1) / dt, h = dt / SUBSTEPS, acc = 0;
        for (int k = 1; k <= SUBSTEPS; k++) {
            double m = axis[i].xm1 + (xm - axis[i].xm1) * k / SUBSTEPS;
            acc = (double)axis[i].w * axis[i].w * (m - axis[i].x)
                + 2.0 * axis[i].z * axis[i].w * (vm - axis[i].v);
            axis[i].v += acc * h;
            axis[i].x += axis[i].v * h;
        }
        axis[i].xm1 = xm;
        out[i] = (float)acc + rigid;
    }
    for (int m = 0; m < 2; m++) {
        motor[m].off2 = motor[m].off1;
        motor[m].off1 = motor[m].off;
    }
    ring[head % RING][0] = out[0];
    ring[head % RING][1] = out[1];
    head++;
    if (head - tail > RING)
        tail = head - RING;
}

// The samples since the last call, at most n: x, y pairs in mm/s^2 (floats)
EXPORT int
wasm_shake_read(float *out, int n)
{
    int got = 0;
    while (tail != head && got < n) {
        out[2 * got] = ring[tail % RING][0];
        out[2 * got + 1] = ring[tail % RING][1];
        tail++;
        got++;
    }
    return got;
}
