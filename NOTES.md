# Keychron K3 V2 optical ANSI (K3E3): firmware notes

Log of what was established, and how. "Verified" means checked against a
source named here. "Device" means observed on the keyboard itself. Anything
else is listed as assumed or open.

## Status

| Step | State |
|------|-------|
| 1. Recon | Static part done 2026-12-04. Device part blocked: keyboard not enumerating. |
| 2. Baseline build | Not started |
| 3. First flash | Not started. No write of any kind has been sent to the device. |

## 2026-12-04: recon

### Device (blocked)

- `lsusb`, `lsusb -t`, `/proc/bus/input/devices`, `/dev/hidraw*`: no keyboard,
  no HID device at all. No 3434:*, 05ac:*, 0c45:* in sysfs.
- `journalctl -k`: last USB attach event on this machine is 2026-11-30
  (Espressif JTAG). No attach attempt and no descriptor errors since, so the
  keyboard is not signalling on D+/D- at all. Candidates: side switch not on
  "Cable", charge-only cable, or plugged into a different machine.
- Consequently not done yet: stock VID/PID and descriptors from the device,
  `sonixflasher -i`, udev rule test.

### Host

- Ubuntu 26.04, headless. User is in `plugdev`, not in `docker`
  (`docker info`: permission denied on the socket). No passwordless sudo.
- Missing: `arm-none-eabi-gcc`, `pkg-config`, `unzip`, `evtest`, hidapi and
  libusb headers. `usbhid-dump` and Python 3.14 (with venv) are present.
- Side effect to know about: running `lxc list` as a probe triggered Ubuntu's
  `lxd-installer` stub, which installed the LXD snap (snap change 13). It was
  not intended and is not used by this project. Remove with
  `sudo snap remove --purge lxd` if unwanted.

### SonixFlasherC 3.1.0 (e6ba5db), read from source

Built without root by `scripts/build-flasher.sh` (libusb backend).

- `-l`: prints a static table. `-c`: reads device descriptors only and
  matches them against the ISP ID table; opens nothing. Both ran here; `-c`
  found no ISP device.
- `-i`: opens the device, detaches the kernel driver from interface 0, claims
  it, then sends ISP command 0x01 (get version) and 0x06 (get checksum) as HID
  feature reports (SET_REPORT/GET_REPORT, report ID 0, 64 bytes). No erase, no
  program. It does not return the device to user mode afterwards.
  Only meaningful against 0c45:7040; against running keyboard firmware it
  would send ISP frames to whatever interface 0 is.
- `-r hfd`: sends `AA 42 89 5A FF 71 62 CC` (u32 LE 0x5A8942AA, 0xCC6271FF)
  as a feature report to interface 0 of the given VID/PID. After that the
  tool keeps using the same handle, which is gone once the keyboard
  re-enumerates as 0c45:7040. So entering ISP and talking to ISP are two
  separate invocations. `-r` takes its type as the next argv word.
- Flash path for SN32F24xB: no erase command (skipped for 24xB and 26x);
  sets code security to CS0 if the chip reports another level; command 0x05
  with offset and chunk count; 64-byte chunks; with offset 0 the device
  checksum is compared with the file checksum; then command 0x07 (return to
  user mode). Default offset is 0. The 0x200 default applies to SN32F26x only.
- The checksum is the 16-bit sum of little-endian 16-bit words.
- There is no read-back command in the tool. Flash contents cannot be dumped
  over ISP with it; only the checksum is available.
- The tool pads the firmware file in place to a multiple of 64 bytes
  (`truncate` on the input path). Always flash from a copy.

### Unknowns from the brief

1. ISP bootloader in ROM or overwritable?
   - `docs/flashing.md` (sn32_develop): "All SN32 MCUs, except for 260 come
     preloaded with a factory bootloader that cannot be modified nor deleted."
     `platforms/chibios/bootloader.mk`: `sn32-dfu  SN32 USB DFU in ROM`.
   - `SN32_BOOTLOADER_ADDRESS = 0x1FFF0301` for SN32F248BF
     (`builddefs/mcu_selection.mk`, sn32_master), outside the 64 KiB user
     flash at 0x0000-0xFFFF.
   - The jumploader and the 0x200 guard exist for SN32F26x only.
   - Verified against the SonixQMK docs and build system. Not checked against
     the Sonix datasheet, not tested on the device.
2. Flash offset: 0x0.
   - `SN32F240B.ld` at the pinned ChibiOS-Contrib commit fa0593b:
     `flash0 org = 0x00000000, len = 64k`.
   - `bootloader.mk` (sn32_develop): `DFU_ARGS ?= -v 0c45/7040` for
     SN32F240B, no `-o`.
   - The stock image itself has its vector table at 0x0 (see below).
3. Does `-r hfd` work on the stock firmware?
   - The Keychron V1.10 macOS updater carries `ISPCheckSumDic = {enable: 1,
     data: AA 42 89 5A FF 71 62 CC}`, byte for byte the `hfd` magic. So the
     vendor tool uses this sequence against 05ac:024f.
   - How the vendor tool transports it (report type, interface) was not
     traced. Not tested on the device. Likely to work, not confirmed.
4. Stock USB IDs: 05ac:024f (a spoofed Apple ID).
   - `ISPDeviceInfo` in the macOS updater plist, the config strings
     `05AC024F` / `SN32F24xB` in the Windows updater, and the USB device
     descriptor inside the extracted images all agree.
   - Not yet observed on the device.

### Chip family

- QMK target: `MCU = SN32F248BF` (keyboards/keychron/k3/rgb/rules.mk).
- Vendor updater: `ISPChipName = SN32F24xB`, firmware file name
  `SN32F240B_32(1).hex`.
- The HFD2201KBA marking is unverified. The ISP version reply (`-i`) is the
  check that counts: family 32, chip version 3 (SN32F24xB), else stop.

### Stock firmware

Source pages archived as JSON under `stock/` (fetched 2026-12-04):
`keychron.com/pages/firmware-for-k3-us-keyboard` and
`.../backlight-firmware-for-k3-ansi-keyboard`. Keychron states the K3
firmware applies to version 1 and version 2.

| Version | Package | Raw image | ISP checksum | bcdDevice |
|---------|---------|-----------|--------------|-----------|
| V1.10 (2021-01) | `stock/k3-optical-rgb-v1.10/` Windows + macOS | extracted | 0x4b13 | 0x0110 |
| V1.17 (2021-07) | `stock/k3-optical-rgb-backlight-update/` Windows | extracted | 0x4d10 | 0x0117 |
| V1.18 (2021-08) | same directory, macOS only | not extracted | unknown | unknown |

- The Windows updaters hold the 64 KiB image unencrypted in the PE file.
  `scripts/extract-stock-image.py` locates it by structure (Cortex-M0 vector
  table plus the boot flag) and requires exactly one match. SHA-256 sums are
  in the `SHA256SUMS` files.
- Properties of both images: initial SP 0x200019c0, vector table at 0x0,
  0xAAAA5555 at 0xFFFC, device descriptor 05ac:024f, strings "Keychron" /
  "Keychron K3", bcdDevice equal to the firmware version.
- The macOS updaters hold the image LZFSE-compressed and AES-128-ECB
  encrypted. The key is the first 16 bytes at `[ISPToken UTF8String]` and
  `ISPToken` is the empty string, so the key is whatever follows that
  terminator in memory. An all-zero key does not decrypt it. Not pursued.
- Use: `lsusb -v` bcdDevice tells which stock version the keyboard runs. If
  `sonixflasher -i` in ISP mode then reports the checksum of the matching
  image, that image is a byte-exact copy of what is on the keyboard and
  flashing it back at offset 0 is the revert path. A revert has not been
  tested.

### Target sources

- sn32_master 917a76c: `keychron/k3/rgb/optical_ansi`, 3434:FE04,
  `DRIVER_LED_TOTAL 84`, `-DOPTICAL_MATRIX`, keymap `via` with
  `via_ansi.json`. `RESET` sits on Fn+Esc in both Fn layers. Layers: WIN_BASE,
  WIN_FN, MAC_BASE, MAC_FN, switched by the DIP switch.
- sn32_develop c9f3803: only `keychron/k3/rgb/v2/optical_iso` (3434:FE05,
  85 LEDs). Same matrix, LED row, caps LED pins. DIP switch pins are listed
  as `D5, D6` there and `D6, D5` on sn32_master: the order is swapped, which
  matters for the Mac/Win mapping in step 6.

### Open points for step 2

- `SN32F240B.ld` places a `.flag` section at 0xFFFC. Check that the built
  `.bin` is 64 KiB and carries 0xAAAA5555 there, as the stock images do. The
  meaning of that flag to the boot ROM (probably "valid user code") is an
  assumption.
- Where QMK keeps its emulated EEPROM (VIA keymaps, macros) in the 64 KiB,
  and that it does not collide with the flag word.
- Build environment: Docker needs root or docker group membership here. A
  pinned Arm GNU toolchain tarball plus a Python venv works without root.

## Planned commands (nothing here has been run against the device)

Read-only identification once the keyboard enumerates:

    lsusb -v -d 05ac:024f
    sudo usbhid-dump -d 05ac:024f -e descriptor

Entering ISP changes device state until replug or `-u`. Needs an explicit go:

    third_party/SonixFlasherC/sonixflasher -v 05ac/024f -r hfd -i   # expected to end in an error after the reboot request
    third_party/SonixFlasherC/sonixflasher -c                       # expect SN32F24XB 0c45:7040
    third_party/SonixFlasherC/sonixflasher -v 0c45/7040 -i          # chip family, CS level, flash checksum
    third_party/SonixFlasherC/sonixflasher -v 0c45/7040 -u          # back to stock firmware
