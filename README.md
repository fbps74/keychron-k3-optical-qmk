<img src="assets/icon.svg" width="64" height="64" alt="">

# QMK on a Keychron K3 V2 optical

Open firmware and a configurator for the Keychron K3 Version 2 with
low-profile optical switches, RGB, ANSI layout (SKU K3E3, MCU Sonix
SN32F248BF), used over the cable.

## Why

The K3 V2 optical is solid hardware, but its factory firmware is closed: it
cannot remap keys, store macros or custom shortcuts, or set lighting per key.
Instead of replacing a working keyboard — and adding to e-waste — this project
gives it open firmware and a simple offline configurator. Every setting lives
inside the keyboard itself, works on both Mac and Windows, and needs no cloud
account or background app.

## What it does

- **Open firmware:** a port of the keyboard to the `sn32_develop` branch of
  [SonixQMK](https://github.com/SonixQMK/qmk_firmware), with VIA support, the
  RGB matrix reachable over VIA, and two custom per-key colour profiles.
- **Offline configurator:** one self-contained HTML file that talks directly to
  the keyboard over WebHID in Chrome. Keys, layers, shortcuts, macros, lighting
  and colour per key are changed live and stored in the keyboard.
- **Desktop app:** the same responsive interface packaged in an Electron shell
  for macOS, with no network access.

![The configurator with a key selected](docs/screenshots/keys.png)

![Painting per-key RGB colours directly on the keyboard](docs/screenshots/lighting-per-key.png)

> [!WARNING]
> This is one person's project for one keyboard. It is not a Keychron product
> and Keychron has nothing to do with it. Flashing the wrong image, or the
> right image to another model (the Gateron-switch K3, the white-backlight K3,
> ISO layouts), can leave a keyboard that no longer starts. It was built and
> tested for use over the cable only; Bluetooth was not tried.

## What is in here

| Path | What |
|------|------|
| `NOTES.md` | Log of everything that was established, and how: what is verified on the keyboard, what is assumed, what is open. Read this first. |
| `upstream.lock`, `toolchain.lock`, `requirements-*.lock` | Pinned upstream commits, compiler and Python packages. |
| `overlay/`, `patches/` | The keyboard port and keymap, as files laid over the pinned QMK tree. |
| `scripts/` | Fetch upstream, build the firmware and the flasher, flash with guards, fetch the stock firmware. |
| `keymap/` | Firmware default keymaps and the keymap currently on the author's keyboard. |
| `tools/` | Command-line VIA client, tests, page build, layout check at a range of window sizes, simulated keyboard. |
| `web/` | The configurator: sources in `web/src/`, built page `web/k3-config.html`. |
| `desktop/` | The Electron shell and its macOS install script. |
| `recon/` | Captured logs of the checks on the keyboard. |
| `stock/` | SHA-256 sums of Keychron's stock firmware. The firmware itself is not included; `scripts/fetch-stock.sh` downloads it from Keychron and verifies it. |
| `udev/` | Linux udev rule for unprivileged access. |

## Using it

Build (Linux, rootless; needs `git`, `uv`, `make`, and a C compiler for the
flasher):

    scripts/fetch-upstream.sh
    scripts/build-firmware.sh develop custom    # the keymap with per-key colours
    scripts/build-flasher.sh

Flashing writes to the keyboard. `scripts/flash.sh` checks the image and the
USB ID before it does anything; its header and `NOTES.md` give the exact
commands and what each mode expects.

Configure: open `web/k3-config.html` in Chrome (or another browser with
WebHID) and press Connect. For the macOS app:

    (cd desktop && npm ci)
    tools/build_desktop.sh

## Licence

GPL-2.0-or-later, see `LICENSE`; the firmware parts derive from QMK. The page
embeds a subset of the Manrope typeface under the SIL Open Font License 1.1
(`web/src/fonts/OFL.txt`).
