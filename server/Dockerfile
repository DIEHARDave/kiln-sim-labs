# Moonraker for kiln-sim's emulated printer, and the bridge that hands it
# the klippy running in the browser tab (server/README.md)
#
# This file may be distributed under the terms of the GNU GPLv3 license.
FROM python:3.12-slim-bookworm

RUN apt-get update && apt-get install -y --no-install-recommends \
        git libsodium23 curl iproute2 && \
    rm -rf /var/lib/apt/lists/*

# the commit Kiln OS ships
ARG MOONRAKER_REF=a07e982a14f77f0bedc15d991df6494abdcf191d
RUN git init -q /opt/moonraker && cd /opt/moonraker && \
    git fetch -q --depth 1 https://github.com/Arksine/moonraker "$MOONRAKER_REF" && \
    git checkout -q FETCH_HEAD && \
    pip install --no-cache-dir -r /opt/moonraker/scripts/moonraker-requirements.txt

COPY bridge.py origins.py entrypoint.sh moonraker.conf /opt/kiln/
RUN chmod 0755 /opt/kiln/entrypoint.sh && \
    useradd --uid 1000 --user-group --home-dir /data --no-create-home kiln

EXPOSE 7125 7127
ENTRYPOINT ["/opt/kiln/entrypoint.sh"]
