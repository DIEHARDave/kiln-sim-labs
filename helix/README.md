# HelixScreen in the simulator

The page's touchscreen (the default; `?screen=sim` shows the sim's own) is
Kiln OS's HelixScreen, the program on the printers' touchscreens, built for WebAssembly:
once for the Creator 5, once for the AD5X (its patches and its option differ). The Sovol
M1D, which runs no Kiln OS, has upstream's (`PRINTER=m1d`). It talks
to the simulated printer's Moonraker (`src/emu/moonshim.ts`), which answers
from Kiln OS's klippy running in the same page.

## Source

HelixScreen is GPLv3. The build comes from these public sources (`SOURCES`):

1. upstream [HelixScreen](https://github.com/prestonbrown/helixscreen) at the
   version Kiln OS pins (`HELIX_VERSION`);
2. Kiln OS's HelixScreen patches for the printer's image
   (`buildroot/patches/shared/helixscreen`, then `creator5/helixscreen` or
   `ad5x/helixscreen`, at the release `../kiln/RELEASE` names);
3. the browser port in `patches/` (this folder):
   - `wasm/`: the Emscripten build (threads, JSPI, SDL on a canvas), the
     runtime file pack, a test page;
   - `MoonrakerClient`'s WebSocket as a transport the page answers
     (`HELIX_PLATFORM_WASM`); no mDNS, outside HTTPS or Wi-Fi supplicant in
     a browser;
   - libhv's HTTP requests answered by the page (REST, files, thumbnails);
   - a fix to LVGL's SDL mouse wheel on Emscripten.

For the M1D: upstream at `HELIX_VERSION_M1D`, the first version that reads its
feeder, without 2; `patches/m1d/` has what the port needs changed there.

`build.sh` does all of it from a clean checkout, with emsdk at the version in
`EMSDK_VERSION`.

## Release

For the Creator 5 and the AD5X `.github/workflows/kiln-release.yml` does this for every Kiln OS
release, with the rest of Kiln's parts (kiln/README.md). By hand:

The built files are not in git. They're attached to a release of this
repository, named in `RELEASE`; the kilnos.org build downloads that release
into `public/helix/`
and checks them against `SHA256SUMS`. To make a new one:

```sh
for p in creator5 ad5x m1d; do
  PRINTER=$p helix/build.sh                    # build/helix-src, build/helix-<p>
  PRINTER=$p py/stage_helix.sh                 # public/helix/
done
gh release create helixscreen-wasm-<n> public/helix/* \
  -R kilnos-labs/kiln-sim --title "HelixScreen for the simulator <n>" \
  --notes-file helix/README.md
echo helixscreen-wasm-<n> > helix/RELEASE
(cd public/helix && sha256sum *) > helix/SHA256SUMS
```

## Running it locally

`py/stage_helix.sh`, then `npm run dev` and open `/`. The dev server isolates the page; on
kilnos.org a service worker does (`src/site/coi-sw.js`, `src/coi.ts`). It
needs a browser with JSPI (Chrome 137 or later).
