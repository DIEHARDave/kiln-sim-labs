# SPDX-License-Identifier: GPL-3.0-or-later
# python-can, the little Klipper's serialhdl uses of it (connect_canbus),
# on the page's bus (src/emu/canbus.js): klippy's sockets on can0 are
# opens of /dev/can0. serialqueue reads and writes the frames itself.
#
# This file may be distributed under the terms of the GNU GPLv3 license.
import os, struct, types


class CanError(Exception):
    pass


class Message(object):
    def __init__(self, arbitration_id=0, data=None, is_extended_id=True, **kw):
        self.arbitration_id = arbitration_id
        self.data = bytes(data or b'')


class Bus(object):
    def __init__(self, channel=None, can_filters=None, **kw):
        import js
        self.fd = os.open('/dev/%s' % (channel,), os.O_RDWR | os.O_NONBLOCK)
        for f in can_filters or []:
            js.kilnHost.can.filter(self.fd, f['can_id'], f['can_mask'])
    def fileno(self):
        return self.fd
    def send(self, msg):
        os.write(self.fd, struct.pack('<IB3x8s', msg.arbitration_id,
                                      len(msg.data), msg.data))
    def shutdown(self):
        if self.fd is not None:
            os.close(self.fd)
            self.fd = None


interface = types.SimpleNamespace(Bus=Bus)
