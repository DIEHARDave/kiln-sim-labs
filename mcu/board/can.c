// Klipper's MCU code in WebAssembly: a CAN port, for boards on a CAN bus
// (SIM_CAN: the Sovol M1D's). Klipper's own console over CAN
// (src/generic/canserial.c) on frames the host carries between the boards
// (src/emu/canbus.js), in place of serial.c's byte queues.
//
// A frame is laid out as Linux's struct can_frame, 16 bytes: the id (32
// bit), the length, 3 bytes of padding, the data.
//
// This file may be distributed under the terms of the GNU GPLv3 license.

#include "../../lib/fast-hash/fasthash.c" // fasthash64
#include "generic/canserial.c" // CanData (its uuid, below)
#include "wasm_board.h"

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#define EXPORT EMSCRIPTEN_KEEPALIVE
#else
#define EXPORT
#endif

struct frame { uint32_t id; uint8_t dlc, pad[3], data[8]; };
#define QFRAMES 1024
static struct frame rxq[QFRAMES], txq[QFRAMES];
static uint32_t rx_head, rx_tail, tx_head, tx_tail;
static uint8_t tx_new; // frames queued since the host last looked
static uint32_t filter_id;

// The board's id on the bus (its config's canbus_uuid), set before
// wasm_main: on the real board a hash of the chip's id
EXPORT void
wasm_set_uuid(const uint8_t *uuid)
{
    memcpy(CanData.uuid, uuid, sizeof(CanData.uuid));
}

// Host to MCU, whole frames: returns how many bytes fit
EXPORT int
wasm_rx(const uint8_t *data, int len)
{
    int i;
    for (i = 0; i + (int)sizeof(struct frame) <= len
             && rx_head - rx_tail < QFRAMES; i += sizeof(struct frame))
        memcpy(&rxq[rx_head++ % QFRAMES], data + i, sizeof(struct frame));
    return i;
}

int
wasm_serial_pending(void)
{
    return rx_head != rx_tail;
}

// The frames that pass the controller's filter (canbus_set_filter)
void
wasm_serial_poll(void)
{
    while (rx_tail != rx_head) {
        struct frame *f = &rxq[rx_tail++ % QFRAMES];
        if (f->id != CANBUS_ID_ADMIN
            && (!filter_id || (f->id != filter_id && f->id != filter_id + 1)))
            continue;
        struct canbus_msg msg = { .id = f->id, .dlc = f->dlc };
        memcpy(msg.data, f->data, sizeof(msg.data));
        canserial_process_data(&msg);
    }
}

// MCU to host: copies out up to max bytes, whole frames
EXPORT int
wasm_tx(uint8_t *out, int max)
{
    int n = 0;
    while (n + (int)sizeof(struct frame) <= max && tx_tail != tx_head) {
        memcpy(out + n, &txq[tx_tail++ % QFRAMES], sizeof(struct frame));
        n += sizeof(struct frame);
    }
    return n;
}

int
canbus_send(struct canbus_msg *msg)
{
    if (tx_head - tx_tail >= QFRAMES)
        return -1;
    struct frame *f = &txq[tx_head++ % QFRAMES];
    memset(f, 0, sizeof(*f));
    f->id = msg->id;
    f->dlc = msg->dlc;
    memcpy(f->data, msg->data, CANMSG_DATA_LEN(msg));
    tx_new = 1;
    return CANMSG_DATA_LEN(msg);
}

void
canbus_set_filter(uint32_t id)
{
    filter_id = id;
}

// No errors on this bus
void
canhw_get_status(struct canbus_status *status)
{
    status->bus_state = CANBUS_STATE_ACTIVE;
}

// New frames for the host since the last call (as serial.c)
int
wasm_serial_tx_new(void)
{
    int n = tx_new;
    tx_new = 0;
    return n;
}
