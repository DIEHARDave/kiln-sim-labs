# Following Kiln OS's releases

`RELEASE` names the Kiln OS release that everything of Kiln's in the simulator is built from:
Klipper with Kiln's patches and configs (`src/kiln/`), the boards' firmware (`src/mcu/wasm/`), the
motor simulation (`src/motor/wasm/`) and HelixScreen (a release of this repository, `helix/`).

Once a day `.github/workflows/kiln-release.yml` looks for a newer release of
[kiln-os](https://github.com/kilnos-labs/kiln-os), test releases too. For a new one it

1. builds all of it from that release's public sources (`update.sh`, `helix.sh`);
2. runs the simulator's tests; the Creator 5's tool change tests against their known failures
   (`heads.sh`, `heads-known.txt`);
3. pushes a branch `kiln-<release>`, makes a pre-release here with HelixScreen's files, and opens a
   pull request to `development`.

Merging the pull request puts it on kilnos.org/sim-next/ at the site's next build. Nothing is merged
or published by itself, and `/sim/` (`master`) changes only by hand. A failed test means that the
simulator has to be adapted to that release first; no pull request comes then.

A release is offered once: while its branch is there, it isn't offered again. To run it by hand, for
any tag or commit: Actions > Follow Kiln OS > Run workflow.

Not from a Kiln OS release, so left alone: the Sovol M1D's files (`src/m1d/`, HelixScreen for it) and
the FLSun printers' boards (`flsun-main`, `adxl`).

On your own computer, with docker and the Emscripten version in `helix/EMSDK_VERSION` on `PATH`:

```sh
kiln/update.sh v1.3.1        # a tag or a commit; from the first release with
                             # klipper/mcu-dicts/FLASHED_CREATOR5 on
kiln/helix.sh creator5       # and ad5x: HelixScreen, into public/helix/
```
