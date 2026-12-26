#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Kiln simulator, boards on the server: klippy under CPython in lockstep
# with native QEMU boards, as the page runs klippy (Pyodide) with its wasm
# boards. The Sovol M1D runs this way (server/native/m1drun.sh).
#
# The same lockstep glue as the page's (py/kiln_lockstep.py) and the same
# chelper changes (py/build_chelper.sh), built natively by
# build_chelper_native.sh. What the page provides in JS this file provides
# in Python:
#
#  - js.kilnHost: the clock (parkTime, advance), as src/emu/klippyhost.js:
#    the boards run to klippy's next wake in steps of --quantum, each parked
#    in turn; klippy's time is the earliest board's.
#  - the boards: each QEMU maps its lockstep page (KilnBridge,
#    qemu/hw/arm/kiln_common.h) from a file (KILN_BRIDGE=<dir>/<name>.kb),
#    which this host makes first, in lockstep.
#  - the printer's Linux: klippy's own API socket (-a) and G-code pty (-I),
#    as native klippy has them, so a real Moonraker connects as to a
#    printer. Bytes on either end the boards' run early: klippy answers
#    within one step of printer time.
#  - the printer around the boards, and the bus that joins them: kiln_m1d.py.
#
# With --pace the printer runs no faster than wall time (times SPEED), as
# a real one; without it, as fast as the boards go.
#
# kiln_native.py --m1d --root DIR --bridge-dir DIR --board NAME [...]
#                --config FILE -a SOCKET -I PTY -l LOG [--pace [SPEED]]
#
# This file may be distributed under the terms of the GNU GPLv3 license.
import argparse, ctypes, json, logging, mmap, os, select, socket, struct
import sys, threading, time, types
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.append(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'server'))
import origins  # noqa: E402

# KilnBridge (qemu/hw/arm/kiln_common.h; src/emu/kilnboard.js)
TX_HEAD, TX_TAIL, RX_HEAD, RX_TAIL = 40, 44, 48, 52
EV_HEAD, EV_TAIL, FLAGS = 56, 60, 68
RUN_UNTIL, PARK_VIRT, RUN_SEQ, PARK_SEQ = 72, 80, 88, 92
TX, TX_SIZE = 96, 64 * 1024
RX, RX_SIZE = TX + TX_SIZE, 16 * 1024
EV, EV_COUNT, REC = RX + RX_SIZE, 65536, 16
IN_HEAD = EV + EV_COUNT * REC
IN_TAIL = IN_HEAD + 4
IN, IN_COUNT = IN_HEAD + 8 + 4 * 8, 1024
SIZE = IN + IN_COUNT * REC
RECORD = struct.Struct('<QBBHI')
IN_RESET, IN_VALUE = 0x83, 0x84
EV_FILAMENT, EV_FAN = 12, 14
MAGIC = 0x4e4c494b
LOCKSTEP = 2
T0 = 1000.
QUANTUM = 0.002

_libc = ctypes.CDLL(None, use_errno=True)
_SYS_FUTEX = {'x86_64': 202, 'aarch64': 98}[os.uname().machine]


class _Timespec(ctypes.Structure):
    _fields_ = [('sec', ctypes.c_long), ('nsec', ctypes.c_long)]


def _futex_wait(addr, seen, seconds):
    ts = _Timespec(int(seconds), int((seconds % 1) * 1e9))
    _libc.syscall(_SYS_FUTEX, ctypes.c_void_p(addr), 0, ctypes.c_uint32(seen),
                  ctypes.byref(ts), None, 0)


def _futex_wake(addr):
    _libc.syscall(_SYS_FUTEX, ctypes.c_void_p(addr), 1, 0x7fffffff,
                  None, None, 0)


class Board:
    """One board's lockstep page, from the host's side (kilnboard.js)"""

    def __init__(self, path, name):
        self.name = name
        fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_TRUNC, 0o644)
        os.ftruncate(fd, SIZE)
        self.mm = mmap.mmap(fd, SIZE)
        os.close(fd)
        self.words = (ctypes.c_uint32 * (TX // 4)).from_buffer(self.mm)
        self.base = ctypes.addressof(self.words)
        self.words[FLAGS // 4] = LOCKSTEP
        self.seq = 0

    def ready(self):
        return self.words[0] == MAGIC

    def park_time(self):
        return struct.unpack_from('<q', self.mm, PARK_VIRT)[0]

    def resume(self, until_ns):
        struct.pack_into('<q', self.mm, RUN_UNTIL, int(until_ns))
        self.words[RUN_SEQ // 4] = (self.words[RUN_SEQ // 4] + 1) & 0xffffffff
        _futex_wake(self.base + RUN_SEQ)

    def parked(self):
        # until the board parks after self.seq
        w = self.words
        while w[PARK_SEQ // 4] == self.seq:
            _futex_wait(self.base + PARK_SEQ, self.seq, 0.1)
        self.seq = w[PARK_SEQ // 4]

    def tx_pending(self):
        return self.words[TX_HEAD // 4] != self.words[TX_TAIL // 4]

    def read_tx(self):
        w = self.words
        tail, head = w[TX_TAIL // 4], w[TX_HEAD // 4]
        n = (head - tail) & 0xffffffff
        a = tail % TX_SIZE
        if a + n <= TX_SIZE:
            out = self.mm[TX + a:TX + a + n]
        else:
            out = self.mm[TX + a:TX + TX_SIZE] + self.mm[TX:TX + a + n - TX_SIZE]
        w[TX_TAIL // 4] = head
        return out

    def write_rx(self, data):
        w = self.words
        head, tail = w[RX_HEAD // 4], w[RX_TAIL // 4]
        n = min(len(data), RX_SIZE - ((head - tail) & 0xffffffff))
        a = head % RX_SIZE
        k = min(n, RX_SIZE - a)
        self.mm[RX + a:RX + a + k] = data[:k]
        self.mm[RX:RX + n - k] = data[k:n]
        w[RX_HEAD // 4] = (head + n) & 0xffffffff
        return n

    def drop_events(self):
        # the events nobody read (a full ring only counts what it loses)
        self.words[EV_TAIL // 4] = self.words[EV_HEAD // 4]

    def read_events(self):
        # the event records since the last call: (t, type, unit, index, value)
        w = self.words
        tail, head = w[EV_TAIL // 4], w[EV_HEAD // 4]
        out = []
        while tail != head:
            out.append(RECORD.unpack_from(self.mm, EV + (tail % EV_COUNT) * REC))
            tail = (tail + 1) & 0xffffffff
        w[EV_TAIL // 4] = head
        return out

    def input(self, typ, unit, index, value):
        # an input record for the board (kilnboard.js _input): a machine's
        # value, a pin, its reset or supply; the board takes it as it runs.
        # One writer: the host's lock
        ring = (ctypes.c_uint32 * 2).from_buffer(self.mm, IN_HEAD)
        head = ring[0]
        if (head - ring[1]) & 0xffffffff >= IN_COUNT:
            return False
        RECORD.pack_into(self.mm, IN + (head % IN_COUNT) * REC, 0, typ, unit,
                         index, value & 0xffffffff)
        ring[0] = (head + 1) & 0xffffffff
        return True

    def power(self, on):
        # the board's supply (kilnboard.js power)
        return self.input(IN_RESET, 1, 0, 1 if on else 0)


class Host:
    """js.kilnHost: klippy's clock is the boards' (klippyhost.js)"""

    def __init__(self, boards, pace=None):
        self.boards = boards
        self.pace = pace               # wall-time cap (speed), or None
        self.chargeHost = None
        self.watch = lambda: []        # fds that end a run early
        self.world = None              # the printer around them (kiln_m1d.M1dWorld)
        self.link = None               # the bus that joins them (kiln_m1d.CanLink)
        self.quantum = QUANTUM
        self.prof = os.environ.get('KILN_PROF') == '1'
        self._prof_reset()

    def _prof_reset(self):
        self.p_t0 = time.monotonic()
        self.p_emu0 = None
        self.p_runs = self.p_calls = 0
        self.p_klippy = self.p_boards = self.p_pace = 0.
        self.p_out = self.p_t0

    def _now(self):
        return min(b.park_time() for b in self.boards) / 1e9

    def parkTime(self):
        return T0 + self._now()

    def status(self, json_text):
        pass

    def _wait_wall(self, emu):
        # hold the printer to wall time; G-code or an API request (an fd
        # ready) ends the wait: klippy takes it now
        if self.pace is None:
            return False
        if self.pace_virt0 is None:
            self.pace_virt0, self.pace_wall0 = emu, time.monotonic()
        lead = (emu - self.pace_virt0) / self.pace - (time.monotonic() - self.pace_wall0)
        if lead <= 0:
            if lead < -0.5:  # behind: don't run fast to catch up
                self.pace_virt0, self.pace_wall0 = emu, time.monotonic()
            return False
        fds = self.watch()
        if fds:
            r, _, _ = select.select(fds, [], [], lead)
            return bool(r)
        time.sleep(lead)
        return False

    pace_virt0 = None

    def advance(self, waketime):
        target = waketime - T0
        t = time.monotonic()
        if self.prof:
            self.p_klippy += t - self.p_out
            self.p_calls += 1
            if self.p_emu0 is None:
                self.p_emu0 = self._now()
        while True:
            now = self._now()
            step = min(target, now + self.quantum) if len(self.boards) > 1 else target
            if self._wait_wall(step):
                break
            if self.prof:
                u = time.monotonic()
                self.p_pace += u - t
                t = u
            if self.link is not None:
                self.link.before()
            # (a board already past the step waits: resumed, it would run on
            # to its next idle point each time and leave the others behind)
            until = max(int(step * 1e9), min(b.park_time() for b in self.boards) + 1)
            running = []
            for b in self.boards:
                if b.park_time() < until or len(self.boards) == 1:
                    b.resume(until)
                    running.append(b)
            for b in running:
                b.parked()
            if self.prof:
                u = time.monotonic()
                self.p_boards += u - t
                t = u
                self.p_runs += 1
            sent = False
            if self.world is not None:
                self.world.update()
            if self.link is not None:
                sent = self.link.after()
            for b in self.boards:
                b.drop_events()
            if self._now() >= target - 1e-9 or sent:
                break
            fds = self.watch()
            if fds and select.select(fds, [], [], 0)[0]:
                break
        if self.prof:
            self.p_out = time.monotonic()
            if self.p_out - self.p_t0 > 10:
                wall = self.p_out - self.p_t0
                emu = self._now() - self.p_emu0
                logging.info("native prof: wall %.1f s emu %.2f s (%.2fx) advance %d"
                             " runs %d klippy %.0f%% pace %.0f%% boards %.0f%%",
                             wall, emu, emu / wall, self.p_calls, self.p_runs,
                             100 * self.p_klippy / wall, 100 * self.p_pace / wall,
                             100 * self.p_boards / wall)
                self._prof_reset()
        return T0 + self._now()


def _control_server(port, controls):
    # the page's Peripherals card and 3D view (/m1d-native/, vite.config.ts)
    class Handler(BaseHTTPRequestHandler):
        def _reply(self, code, obj):
            body = json.dumps(obj).encode()
            self.send_response(code)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            if self.path.rstrip('/') in ('', '/state'):
                return self._reply(200, controls.state())
            path, _, query = self.path.partition('?')
            if path == '/path':
                since = query.partition('since=')[2]
                return self._reply(200, controls.path(int(since) if since.isdigit() else None))
            self._reply(404, {'error': 'GET /state or /path'})

        def do_POST(self):
            # (another site open in a browser may not: server/origins.py)
            if not origins.allowed(self.headers.get('Origin'), self.headers.get('Host')):
                return self._reply(403, {'error': "only the simulator's own page"})
            try:
                n = int(self.headers.get('Content-Length') or 0)
                msg = json.loads(self.rfile.read(n) or b'{}')
                if self.path != '/peripherals':
                    return self._reply(404, {'error': 'POST /peripherals'})
                controls.set(msg)
            except (ValueError, KeyError, TypeError) as e:
                return self._reply(400, {'error': str(e)})
            self._reply(200, controls.state())

        def log_message(self, fmt, *args):
            pass
    srv = ThreadingHTTPServer(('127.0.0.1', port), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    logging.info("kiln: controls on 127.0.0.1:%d", srv.server_port)
    return srv


def _js_modules(host):
    # the page's JS, as klippy's side (kiln_lockstep.py, kiln_shims.py)
    # reaches it
    js = types.ModuleType('js')
    js.kilnHost = host
    js.Object = types.SimpleNamespace(fromEntries=dict)
    sys.modules['js'] = js
    pyodide = types.ModuleType('pyodide')
    ffi = types.ModuleType('pyodide.ffi')
    ffi.run_sync = lambda x: x
    ffi.to_js = lambda x, **kw: x
    pyodide.ffi = ffi
    sys.modules['pyodide'] = pyodide
    sys.modules['pyodide.ffi'] = ffi


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--root', required=True, help="klippy/ and home/pyodide/ (the lockstep glue)")
    ap.add_argument('--bridge-dir', required=True)
    ap.add_argument('--board', action='append', required=True,
                    help="NAME: <bridge-dir>/NAME.kb")
    ap.add_argument('--config', required=True)
    ap.add_argument('-a', dest='apiserver', required=True)
    ap.add_argument('-I', dest='input', required=True)
    ap.add_argument('-l', dest='logfile')
    ap.add_argument('--pace', nargs='?', type=float, const=1.0)
    ap.add_argument('--m1d', action='store_true', required=True, help="the Sovol M1D's"
                    " world and CAN bus (kiln_m1d.py): boards mcu, main, t0,"
                    " flex, nozzle, feed, chamber")
    ap.add_argument('--quantum', type=float, default=QUANTUM, help="seconds"
                    " the boards run between looks at each other")
    ap.add_argument('--control-port', type=int, help="the world's"
                    " controls on 127.0.0.1:PORT")
    ap.add_argument('--keep', help="a file for the card's state, kept"
                    " across starts")
    args = ap.parse_args()

    handlers = [logging.FileHandler(args.logfile)] if args.logfile else None
    logging.basicConfig(level=logging.INFO, handlers=handlers,
                        format='%(message)s')

    boards = [Board(os.path.join(args.bridge_dir, name + '.kb'), name)
              for name in args.board]
    logging.info("kiln: waiting for %d boards", len(boards))
    deadline = time.monotonic() + 120
    while not all(b.ready() for b in boards):
        if time.monotonic() > deadline:
            sys.exit("kiln: boards not up: %s"
                     % [b.name for b in boards if not b.ready()])
        time.sleep(0.05)
    for b in boards:
        b.parked()
    host = Host(boards, args.pace)
    host.quantum = args.quantum
    import kiln_m1d
    host.link = kiln_m1d.CanLink(boards, next(b for b in boards if b.name == 'mcu'))
    host.world = kiln_m1d.M1dWorld(boards, args.keep, host.link)
    sys.modules['can'] = kiln_m1d.can_module(host.link)
    if args.control_port:
        _control_server(args.control_port, host.world)
    _js_modules(host)

    # klippy and the page's glue
    root = os.path.abspath(args.root)
    # the host's own modules where the bundle has Pyodide's stand-ins
    # (greenlet over JSPI, pwd, grp)
    import greenlet, pwd, grp  # noqa: F401
    sys.path[:0] = [os.path.join(root, 'home', 'pyodide')]
    import urllib.request
    real_urlopen = urllib.request.urlopen
    kl_klippy = os.environ['KILN_KLIPPY'] = os.path.join(root, 'klippy')
    import subprocess
    programs = {n: getattr(subprocess, n) for n in ('Popen', 'run', 'check_output', 'call')}
    import kiln_lockstep as kl
    # the printer's macros run its own scripts (the nozzle camera's), in
    # m1drun.sh's view of the printer: programs start here
    for n, f in programs.items():
        setattr(subprocess, n, f)
    import kiln_shims
    kiln_shims.install()
    # a real Moonraker on this machine: urllib as it is
    urllib.request.urlopen = real_urlopen
    import klippy, reactor

    serial_fds = set()

    def watch():
        # the reactor's fds but the boards' ports (their bytes come in
        # through the run itself)
        r = getattr(host, 'reactor', None)
        if r is None:
            return []
        return [fd for fd in r._fds if fd not in serial_fds and fd not in hung]
    host.watch = watch

    # A program's pipe it closed says so at every poll (POLLHUP) until klippy's
    # next timer sees the program ended. klippy's clock only moves when nothing
    # is ready, so that timer never came: a hang-up counts once.
    hung = set()
    orig_poll = kl.LockstepReactor._poll_now
    orig_unregister = kl.LockstepReactor.unregister_fd

    def poll_now(self):
        res = orig_poll(self)
        ended = {fd for fd, ev in res if not ev & (select.POLLIN | select.POLLOUT)}
        res = [(fd, ev) for fd, ev in res if fd not in ended or fd not in hung]
        hung.clear()
        hung.update(ended)
        return res

    def unregister_fd(self, handler):
        hung.discard(handler.fd)
        return orig_unregister(self, handler)
    kl.LockstepReactor._poll_now = poll_now
    kl.LockstepReactor.unregister_fd = unregister_fd
    orig_init = kl.LockstepReactor.__init__

    def reactor_init(self):
        orig_init(self)
        host.reactor = self
    kl.LockstepReactor.__init__ = reactor_init
    orig_start = kl._start_session

    def start_session(self, serial_dev, *a, **kw):
        serial_fds.add(serial_dev.fileno())
        return orig_start(self, serial_dev, *a, **kw)
    import serialhdl
    serialhdl.SerialReader._start_session = start_session

    # the G-code pty, as klippy -I makes it
    master, slave = os.openpty()
    os.set_blocking(master, False)
    try:
        os.unlink(args.input)
    except FileNotFoundError:
        pass
    os.symlink(os.ttyname(slave), args.input)
    import tty
    tty.setraw(slave)
    start_args = {'config_file': args.config, 'apiserver': args.apiserver,
                  'start_reason': 'startup', 'gcode_fd': master,
                  'software_version': 'kiln-sim-native',
                  'cpu_info': 'kiln-sim native boards', 'device': 'server',
                  'linux_version': os.uname().release}
    if args.logfile:
        start_args['log_file'] = args.logfile
    logging.info("kiln: %d boards in lockstep, klippy from %s, pace %s",
                 len(boards), kl_klippy, args.pace)
    while True:
        r = kl.LockstepReactor()
        kiln_shims.attach(r)
        printer = klippy.Printer(r, None, start_args)
        res = printer.run()
        if res in ['exit', 'error_exit']:
            return res
        r.finalize()
        start_args['start_reason'] = res


if __name__ == '__main__':
    main()
