# SPDX-License-Identifier: GPL-3.0-or-later
# Kiln simulator: what Sovol's M1D klippy needs in the page, set up before
# klippy loads (py/kiln_lockstep.py imports this module when the bundle has
# it; py/m1d/stage_m1d.sh puts it in).
#
# OpenCV: Sovol's camera calibrations import it at the top of modules every
# start loads. Pyodide's bundle here has none, and the camera's part stays
# out of the simulator: the import works, a use says why it doesn't.
#
# The camera's print monitor (firmware of December 2026 on): its macros stop
# it 20 s after every start and when a print ends, with a shell command. It
# never runs here, so that command says what its script says then. The page
# runs no other: those fail (kiln_lockstep.py).
#
# This file may be distributed under the terms of the GNU GPLv3 license.
import os
import subprocess
import sys
import types


class _NoCV2(types.ModuleType):
    def __getattr__(self, name):
        if name.startswith('__'):
            raise AttributeError(name)
        raise RuntimeError("the simulator has no camera (cv2.%s)" % (name,))


sys.modules['cv2'] = _NoCV2('cv2')


class _MonitorStopped(object):
    returncode = 0
    def __init__(self):
        r, self._w = os.pipe()
        self.stdout = os.fdopen(r, 'rb', 0)
        os.write(self._w, b"[SPAGHETTI] monitor already stopped\n")
    def poll(self):
        return self.returncode
    def terminate(self):
        pass
    def __del__(self):
        os.close(self._w)


_no_processes = subprocess.Popen


def _popen(args, *rest, **kwargs):
    if [os.path.basename(a) for a in args] == ['spaghetti_monitor_ctl.sh', 'stop']:
        return _MonitorStopped()
    return _no_processes(args, *rest, **kwargs)


subprocess.Popen = _popen
