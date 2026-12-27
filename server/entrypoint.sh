#!/bin/sh
# Moonraker for kiln-sim, with the bridge to the tab's klippy (bridge.py)
#
# This file may be distributed under the terms of the GNU GPLv3 license.
set -eu
data=/data/printer_data
mkdir -p "$data/config" "$data/logs" "$data/gcodes" "$data/database"
# Moonraker and the bridge run as the user kiln, not root (a volume from
# before that is root's: hand it over)
chown -R kiln:kiln /data
# the image's config on every start: it is part of the sim, not edited
# here, and root's, so nobody changes it through Moonraker
chown -R root:root "$data/config"
cp /opt/kiln/moonraker.conf "$data/config/"
chmod -R a+rX,go-w "$data/config"
as_kiln="setpriv --reuid=kiln --regid=kiln --init-groups --no-new-privs"
export HOME=/data
$as_kiln python3 /opt/kiln/bridge.py &
cd /opt/moonraker
exec $as_kiln python3 -m moonraker -d "$data"
