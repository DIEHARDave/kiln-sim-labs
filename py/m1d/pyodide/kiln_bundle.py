# SPDX-License-Identifier: GPL-3.0-or-later
# Kiln simulator: what Sovol's M1D klippy needs in the page, set up before
# klippy loads (py/kiln_lockstep.py imports this module when the bundle has
# it; py/m1d/stage_m1d.sh puts it in).
#
# OpenCV: Sovol's camera calibrations import it at the top of modules every
# start loads. Pyodide's bundle here has none, and the camera's part stays
# out of the simulator: the import works, a use says why it doesn't.
#
# This file may be distributed under the terms of the GNU GPLv3 license.
import sys
import types


class _NoCV2(types.ModuleType):
    def __getattr__(self, name):
        if name.startswith('__'):
            raise AttributeError(name)
        raise RuntimeError("the simulator has no camera (cv2.%s)" % (name,))


sys.modules['cv2'] = _NoCV2('cv2')
