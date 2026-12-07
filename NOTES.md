# Keychron K3 V2 optical ANSI (K3E3): firmware notes

Log of what was established, and how. "Verified" means checked against a
source named here. "Device" means observed on the keyboard itself. Anything
else is listed as assumed or open.

## Status

| Step | State |
|------|-------|
| 1. Recon | Done 2026-12-04. |
| 2. Baseline build | Done 2026-12-04. Reproducible, image checks pass. |
| 3. First flash | Done 2026-12-04. Patched image 0dd14c9c is on the keyboard and verified (keys, RGB, caps LED, Mac/Win switch, Fn+Esc, ROM round trip, VIA under load). Open: bootmagic. |
| 4. Runtime configuration | Tooling done and verified 2026-12-04 (CLI, write, read back, replug, macro playback). The user's own keymap and macros are still to be defined. |
| 5. RGB | Not started; needs firmware changes (RGB is not reachable over VIA in this build). |
| 6. Port to sn32_develop | Done 2026-12-04: image 3d3f13ac is on the keyboard and verified, including caps LED and RGB as seen by the user. Open: Mac-layer media keys, bootmagic. |
| 7. Web configurator | The first version worked in Chrome on the user's Mac (lighting changed, lock shortcut assigned). Redesigned 2026-12-04 after the approved Paper design; the redesign is checked against a simulated keyboard only, not yet against the keyboard or in Chrome on the Mac. Desktop app (Electron, macOS) built 2026-12-05; shell tested on Linux only, the macOS app itself has not been started yet. Since 2026-12-07 the page follows the window size (692 x 774 to 3440 x 1340 checked in headless Chromium and in Electron for Linux; not seen on the Mac). |
| 8. Per-key colours | Done 2026-12-04: image 14320fb3 on the keyboard, verified from the host and by the user (red WASD/arrows, Fn+P, Fn+G, page on the Mac). First-boot fix exists in source only (image 022a7def). |

## 2026-12-04: recon

### Device (stock firmware, read-only via sysfs)

Raw capture: `recon/stock-usb-descriptors.txt`.

- Attached 09:49:13 on port 1-7 (the first `lsusb` of this session ran just
  before that and did not see it).
- 05ac:024f, bcdDevice 1.17, manufacturer "Keychron", product "Keychron K3",
  no serial. Full speed, bus powered, 100 mA, remote wakeup.
- Interface 0: boot keyboard, EP 0x81 IN 16 bytes. Its report descriptor ends
  in a 64-byte feature report without report ID. That is the channel
  SonixFlasherC uses for `-r` (SET_REPORT feature, ID 0, 64 bytes, interface
  0).
- Interface 1: report IDs 1-6 (NKRO bitmap, system control, consumer, mouse,
  vendor page 0xFFFF), EP 0x82 IN 16 bytes.
- Kernel binds `hid-apple` because of the spoofed ID. Event nodes event10
  (interface 0) and event11 (interface 1) at capture time.
- The device descriptor, configuration descriptor and both HID report
  descriptors occur byte for byte in the extracted V1.17 image (offsets
  0x77da, 0x7981, 0x77ec, 0x7845). In the V1.10 image the device descriptor
  differs (bcdDevice). So the keyboard runs stock V1.17.
- `udev/70-keychron-k3.rules` installed 10:14; usb, hidraw and event nodes
  are `root:plugdev 0660` (checked with `ls -la`).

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
  as a feature report to interface 0 of the given VID/PID, then keeps using
  the same handle for the ISP commands. `-r` takes its type as the next argv
  word. (My first reading, that the handle would go stale, was wrong for this
  firmware: see the ISP probe below.)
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
   - Both magic words are adjacent literals in the stock images (V1.17:
     0x1610 / 0x1614, V1.10: 0x15dc / 0x15e0). The sonix/evision magic does
     not occur. The boot ROM entry 0x1FFF0301 is a literal at 0x158 in both,
     the same address QMK jumps to.
   - Interface 0 of the running keyboard exposes the 64-byte feature report
     without report ID that the flasher writes to.
   - Device-verified 2026-12-04: it works, see the ISP probe below.
4. Stock USB IDs: 05ac:024f (a spoofed Apple ID). Device-verified, see above.
   - Also matches `ISPDeviceInfo` in the macOS updater plist and the config
     strings `05AC024F` / `SN32F24xB` in the Windows updater.

### Chip family

- QMK target: `MCU = SN32F248BF` (keyboards/keychron/k3/rgb/rules.mk).
- Vendor updater: `ISPChipName = SN32F24xB`, firmware file name
  `SN32F240B_32(1).hex`.
- The HFD2201KBA marking is unverified (case not opened).
- Device-verified 2026-12-04: the boot ROM reports family 32, chip version 3,
  which SonixFlasherC maps to SN32F24xB (64 KiB, 1024 pages).

### Stock firmware

Source pages (read 2026-12-04; copies are kept locally under `stock/`,
outside git):
`keychron.com/pages/firmware-for-k3-us-keyboard` and
`.../backlight-firmware-for-k3-ansi-keyboard`. Keychron states the K3
firmware applies to version 1 and version 2.

| Version | Package | Raw image | ISP checksum | bcdDevice |
|---------|---------|-----------|--------------|-----------|
| V1.10 (2021-01) | `stock/k3-optical-rgb-v1.10/` Windows + macOS (fetched by `scripts/fetch-stock.sh`, not in git) | extracted | 0x4b13 | 0x0110 |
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
- The keyboard runs V1.17 (bcdDevice and descriptors, see above), but the
  boot ROM reports flash checksum 0x4611 where the published V1.17 image sums
  to 0x4d10. See the ISP probe below. The published image is therefore the
  best available revert image, not a verified copy of this keyboard's flash.
  A revert has not been tested.

### ISP probe on the device (2026-12-04 10:14, with go)

Log: `recon/isp-probe-01-reboot-hfd.log`. One invocation:
`sonixflasher -v 05ac/024f -r hfd -i -d`. Sent: the hfd magic, ISP command
0x01 (version) and 0x06 (checksum). Nothing was erased or programmed.

- `-r hfd` works. The keyboard does not re-enumerate: same bus address, still
  05ac:024f in sysfs, no bus reset in the kernel log. It answers the ISP
  protocol on that handle straight away. When the kernel re-probed interface
  0 afterwards it got a different report descriptor (64-byte input plus
  64-byte feature report), and the keyboard stopped typing. Interpretation,
  not verified: the stock firmware jumps to the boot ROM (0x1FFF0301) with
  USB left up, and the host keeps its cached device descriptor.
- Version reply `01 aa 55 00 fa fa fa fa 20 03 00 00 00 00 5a 5a`: family 32,
  chip 3 (SN32F24xB), code security 0x5A5A = CS1.
- Checksum reply: 0x4611. Published V1.17 image: 0x4d10 (V1.10: 0x4b13).
  Tried offline without a match: prefix and suffix sums, byte sum, all-zero
  pages counted as erased. Not explained. Candidates: settings or per-unit
  data stored in flash, a factory build that differs from the published one,
  or a ROM checksum that behaves differently under CS1.
- CS1 has two consequences. The flasher sets CS0 before programming; what
  the ROM does to the flash contents at that moment is not documented in the
  tool. And there is no way to read the current contents out first. The first
  flash is therefore a one-way step for whatever differs from the published
  image.
- Leaving ISP: `-u` was not sent (it would have gone to another ID than
  agreed). Unplugging and replugging at 10:18 brought the stock firmware back
  with its normal descriptors. Device-verified.
- USB ID per entry path. From stock via hfd magic: 05ac:024f (verified).
  After a reset into the ROM (QK_BOOT, bootmagic, BOOT pad): 0c45:7040
  according to the flasher table and QMK; not yet seen on this keyboard.

### Baseline build (2026-12-04)

`scripts/build-firmware.sh via` builds `keychron/k3/rgb/optical_ansi:via`
from the unmodified sn32_master tree. Inputs are pinned in `upstream.lock`,
`toolchain.lock` (Arm GNU Toolchain 10.3-2021.10) and `requirements.lock`
(Python 3.11, qmk 1.1.2, milc 1.8.0; milc 2.x breaks this qmk CLI).
`SKIP_VERSION=yes` keeps date and git hash out of the image.

- Two clean builds gave the same image:
  sha256 `c49d7531a57a8dee080abf84b4aab51ad7d074c9f0d4a95452227be3854b072b`,
  ISP checksum 0x4ff5.
- No compiler or linker warnings in the build log.
- 65536 bytes. `.vectors` at 0x0, initial SP 0x20000400, reset 0x191, all 47
  used vectors are Thumb addresses in flash. Code and data end at 0xC780
  (51072 bytes). 0xAAAA5555 at 0xFFFC from the `.flag` section, same value
  and place as in the stock images. The gap is zero-filled.
- RAM: 3072 stack + 1148 data + 1688 bss, 2280 heap, of 8192.
- Optical target: `cflags.txt` has `-DOPTICAL_MATRIX` and
  `-DKEYBOARD_keychron_k3_rgb_optical_ansi`; the define sets
  `PRESSED_KEY_PIN_STATE 1` in `drivers/led/sn32/matrix_sn32f24xx.c`.
  Device descriptor in the image: 3434:fe04, bcdDevice 0x0001, strings
  "Keychron" / "K3 RGB".
- Bootloader entry: literal 0x1FFF0301 present (`bootloader_jump` sets a RAM
  magic and resets; the reset path jumps to the ROM before USB starts).
  `BOOTMAGIC_ENABLE = yes`, so holding Esc (matrix 0,0) while plugging in is
  a second way in that does not depend on the keymap.
- Emulated EEPROM: 23 pages of 64 bytes at 0xFA00-0xFFBF (1471 usable
  bytes); the last page with the flag is guarded. No overlap with code. Every
  flash of a 64 KiB image overwrites it, so VIA settings reset on each flash.
- Not defined in the baseline: `NO_USB_STARTUP_CHECK`. Only relevant if
  enumeration on plug-in turns out unreliable.

### Target sources

- sn32_master 917a76c: `keychron/k3/rgb/optical_ansi`, 3434:FE04,
  `DRIVER_LED_TOTAL 84`, `-DOPTICAL_MATRIX`, keymap `via` with
  `via_ansi.json`. `RESET` sits on Fn+Esc in both Fn layers. Layers: WIN_BASE,
  WIN_FN, MAC_BASE, MAC_FN, switched by the DIP switch.
- sn32_develop c9f3803: only `keychron/k3/rgb/v2/optical_iso` (3434:FE05,
  85 LEDs). Same matrix, LED row, caps LED pins. DIP switch pins are listed
  as `D5, D6` there and `D6, D5` on sn32_master: the order is swapped, which
  matters for the Mac/Win mapping in step 6.

## First flash (step 3): plan, not executed

    scripts/flash.sh stock build/keychron_k3_rgb_optical_ansi_via.bin \
        c49d7531a57a8dee080abf84b4aab51ad7d074c9f0d4a95452227be3854b072b

which runs `sonixflasher -v 05ac/024f -r hfd -f <temp copy>` (offset 0).
Sequence in the tool: hfd magic, version query, 5 s countdown, set CS0,
program 1024 chunks at offset 0, compare checksum (expect 0x4ff5), return to
user mode. Expected result: the keyboard enumerates as 3434:fe04.

Recovery, in order:
1. Flash aborts or the checksum differs: the ROM keeps running. Repeat with
   `stock` mode if the device is still 05ac:024f, with `isp` mode if it has
   come back as 0c45:7040.
2. QMK runs: Fn+Esc, or Esc held while plugging in, then `isp` mode.
3. QMK does not start or has no USB: BOOT pad to GND while plugging in, then
   `isp` mode. Reported by others for this board, not verified here.
4. Back to stock: `isp` mode with
   `stock/k3-optical-rgb-backlight-update/K3-optical-rgb-ansi-V1.17.stock.bin`.
   Untested, and not byte-identical to the current flash (see ISP probe).

## 2026-12-04: first flash and what followed

### Flash (10:24, with explicit go)

Log: `recon/flash-01-baseline-via.log`. Command as planned:
`scripts/flash.sh stock build/keychron_k3_rgb_optical_ansi_via.bin c49d7531...b072b`.

- Tool output: CS1 -> CS0, program mode at offset 0x0000, 1024 chunks,
  "Programming verified successfully", ROM flash checksum 0x4ff5 equal to the
  file checksum, return to user mode. Exit code 0.
- 10:24:19 disconnect, 10:24:20 new device 3434:fe04, bcdDevice 0.01,
  "Keychron" / "K3 RGB". Three HID interfaces: boot keyboard, raw HID
  (usage page 0xFF60, 32-byte reports), system + consumer control.
- The stock firmware is gone from the keyboard from this point on.

### VIA raw HID (read-only queries, 10:25)

- Protocol version 0x0009, 4 layers, 16 macros, macro buffer 217 bytes,
  keycode [layer 0, row 0, col 0] = 0x0029 (Esc).
- `id_lighting_get_value` is answered with 0xFF (unhandled). RGB matrix
  cannot be controlled over VIA in this build, matching `"lighting": "none"`
  in via_ansi.json. Relevant for steps 4 and 5.
- `id_switch_matrix_state` at idle: exactly the 12 matrix positions that have
  no key in LAYOUT_75_ansi read as set ([1,14] [2,14] [3,12] [3,14] [4,1]
  [4,12] [5,3] [5,4] [5,5] [5,7] [5,8] [5,9]) and no real key does. A
  position without a switch reads "pressed" with the active-high optical
  sense. This confirms the ANSI matrix map on the hardware: [2,13] has a
  switch, [3,12] and [4,1] do not.

### Key test: stopped, firmware stopped responding (10:25-10:27)

Tool: `tools/keytest.py` (grabs the evdev nodes, polls the switch matrix over
VIA at roughly 300 Hz, records evdev key events). Log:
`recon/keytest-01-baseline.log`.

- 10:25:51 start. Caps LED toggled three times through an EV_LED write (not
  yet confirmed visually by the user).
- For more than 60 s the matrix polls were answered and showed no key press.
- Then a VIA query got no reply within 0.5 s and the tool aborted. No kernel
  message, no disconnect; the device is still listed as 3434:fe04.
- Afterwards, read-only: three more VIA queries with a 2 s timeout, no reply.
  Standard control requests on EP0 (GET_DESCRIPTOR device and string,
  GET_STATUS) are answered immediately. No evdev events.
- Reading: USB interrupt handling is alive, the raw HID path (serviced from
  the main loop) is not. Whether the main loop as a whole is stuck (keys and
  RGB animation frozen) cannot be seen from the host.
- Cause unknown. Candidates, none tested: a hang triggered by the first key
  press, a hang triggered by the sustained raw HID polling, a time-dependent
  hang independent of both.
- Nothing further was sent to the keyboard.

Not yet verified: every key, RGB, Mac/Win switch, caps LED (visually),
Fn+Esc into the bootloader, and 0c45:7040 as the ROM ID after a reset.

### Second session with the user at the keyboard (11:52-12:09)

The user had been away during the first key test and had pressed nothing, so
that hang happened without any key press.

- 11:52 the keyboard was still hung from 10:27 (no VIA reply). Replug at
  11:53:04: clean enumeration as 3434:fe04. Cold start works.
- Passive key test (`recon/keytest-02-passive.log`, evdev only, nothing sent
  to the keyboard): all 82 keys that produce key events were seen, 84
  key-down events for 81 distinct codes, which is exactly one press per key
  (PrtSc sends Shift+GUI+3 on the Mac layer). No stuck or doubled keys. After
  240 s one VIA query was answered, uptime 244.4 s.
- Reported by the user: Fn+Light switches the lighting off and on (RGB_TOG,
  so Fn works), the LEDs run a fading effect.
- The keyboard is on the Mac layer with the side switch in its current
  position. The switch itself has not been exercised yet.
- Caps Lock key: four presses registered; the script set the caps LED after
  each (`recon/interactive-check-01.log`). Visual confirmation by the user
  still open.
- Fn+Esc at 12:07:29: disconnect, then 0c45:7040 (bcdDevice 1.01, no
  strings). `sonixflasher -c` lists SN32F24XB. `-i`: SN32F24XB, CS0, flash
  checksum 0x4e8a. `-u`: back to 3434:fe04 (`recon/isp-probe-02-qk-boot.log`).
  The ROM ID after a reset is therefore device-verified, and so is the
  QK_BOOT path.
- The checksum moved from 0x4ff5 (right after flashing) to 0x4e8a without
  any flash in between: QMK wrote its emulated EEPROM. The ROM sum covers the
  data pages too. That makes "settings stored in flash" the likely reason
  the stock firmware summed to 0x4611 instead of 0x4d10; not proven.
- Enumeration after `-u` at 12:07:48: one failed attempt first (detected as
  low speed, two "device descriptor read/64, error -71"), then a normal
  full-speed enumeration. Not seen after the cable replug or after the flash.
  Keep an eye on it (NO_USB_STARTUP_CHECK rumour).

### Raw HID hang reproduced (12:08)

`tools/via_stress.py --count 30000` (id_uptime requests back to back, about
250 per second): no reply to request 1622 after 6.5 s
(`recon/via-stress-01.log`). Same state as at 10:27.

- The hang is triggered by sustained raw HID traffic, not by key presses and
  not by uptime alone (244 s without traffic was fine).
- Source reading, not verified on the device: `raw_hid_send()` in
  `tmk_core/protocol/chibios/usb_main.c` calls `chnWrite()` without a
  timeout from the main loop. If the IN endpoint misses a completion, the
  main loop blocks forever while EP0, served from the interrupt, keeps
  answering. That matches what the host sees.
- Unknown: the dependence on request rate, and whether sn32_develop has the
  same problem.
- Consequence for step 4: a VIA CLI on this build can hang the keyboard.
  Recovery is a replug; nothing is damaged.

### Mac/Win switch, enumeration and rate dependence (12:10-12:14)

- Replug at 12:10:31: again one failed first attempt (low speed, two
  "device descriptor read/64, error -71"), then full-speed enumeration as
  3434:fe04 one second later. That is 2 of 3 cable plug-ins or returns from
  the ROM today; the kernel recovers by itself each time.
- Mac/Win switch (`recon/interactive-check-02-switch.log`): the key at
  matrix [5,1] sent KEY_LEFTALT twice (Mac layer), then KEY_LEFTMETA after
  the user moved the side switch (Win layer). The switch selects the layer
  at runtime. The way back was not captured (the script stopped after three
  presses), and which physical position is which is not recorded.
- `tools/via_stress.py --count 3000 --hz 20`: all 3000 requests answered in
  150 s, worst latency 3.4 ms (`recon/via-stress-02-20hz.log`). Together
  with the hangs at about 180-250 requests per second (after more than
  10000 and after 1621 requests) this points to a rate-dependent race, but
  three runs do not make a statistic.
- Driver reading (`lib/chibios-contrib/.../SN32F2xx/USB/hal_usb_lld.c`,
  pinned fa0593b): the endpoint interrupt serves an endpoint, which can
  re-arm it from the callback, and only afterwards clears that endpoint's
  ACK flag. A completion that lands between re-arm and clear would be lost
  and leave the endpoint waiting forever. The driver at the sn32_develop pin
  (ChibiOS-Contrib 4b5588b) has the same order. Hypothesis only.
- Open question that decides the fix: while VIA is dead, do keys still
  work? Dead keys mean the main loop is blocked in `chnWrite()` (IN side);
  working keys mean the OUT side stopped receiving.

### Root cause of the raw HID hang and fix (12:27-12:46)

- Measurement on the hung firmware (`recon/hang-out-acceptance-01.log`):
  eight further 32-byte OUT reports were accepted within a millisecond each,
  the ninth timed out after 5 s, and no reply came back. Four replies fill
  the IN queue (RAW_IN_CAPACITY 4), the next `chnWrite()` blocks the main
  loop, four more requests fill the OUT queue. So the OUT side works and the
  raw IN endpoint never completes its transfer.
- Cause in `hal_usb_lld.c` at the pinned ChibiOS-Contrib fa0593b: the
  interrupt handler reads `INSTS` and then writes
  `INSTSC = ~(mskEP0_PRESETUP | mskERR_SETUP)`, clearing every other flag,
  including one raised between the two instructions. That completion is never
  served. The handler runs at least once per millisecond (SOF interrupt), so
  each transfer has a small chance of being hit. It applies to every IN
  endpoint, including the keyboard report endpoint, whose send path suspends
  the main thread until the previous report completes.
- The driver at the sn32_develop pin (4b5588b) no longer has the blanket
  clear; the rest of the handler is the same apart from SOF handling.
- Fix: `patches/chibios-contrib/0001-sn32-usb-keep-pending-interrupt-flags.patch`.
  Pending flags are kept; every handler already clears its own flag;
  ERR_TIMEOUT, which has no handler, is cleared when seen.
- Patched image: sha256
  `0dd14c9c839f7ac0527b0f8b0e997acf3c96f72974720bf668d145892225f2ad`, ISP
  checksum 0xabea, reproducible (two builds). 510 bytes differ from the
  baseline, all inside the USB interrupt handler (0x8d22-0x8f2b). Size,
  vector table, boot flag and descriptor checked as for the baseline.
  `PATCHES=no scripts/build-firmware.sh` still gives the baseline c49d7531.
- Flash at 12:39 with the user's go (`recon/flash-02-usb-irq-patch.log`):
  `scripts/flash.sh isp ... 0dd14c9c...` to 0c45:7040, ROM checksum 0xabea
  verified, back as 3434:fe04 one second later without an enumeration error.
- `tools/via_stress.py --count 100000` on the patched image: all 100000
  requests answered in 400 s, worst latency 24.4 ms
  (`recon/via-stress-04-patched.log`). Before the patch the same test hung
  after 1621 and after 4640 requests.
- Confirmed by the user: the caps LED followed the four Caps Lock presses,
  and the Light key changes the effect.
- Bootmagic: the user was asked to hold Esc while plugging in at 12:33. The
  keyboard came up as normal QMK, so bootmagic did not trigger in this one
  attempt (whether Esc was actually held is not confirmed). Fn+Esc at 12:39
  entered the ROM. Treat bootmagic as not working until shown otherwise.
- Enumeration at the 12:33 plug-in: again one failed low-speed attempt, then
  fine. Three of four cable plug-ins so far.
- Key test on the patched image (`recon/keytest-03-patched.log`, matrix
  polled over VIA at 50 Hz plus evdev): 84 of 84 keys seen in the matrix,
  including Fn and Light; 84 key-down events for 81 distinct codes, the same
  one-press-per-key picture as before the patch. The single "press without
  release" is the last key, pressed as the test ended. VIA still answered
  after 731 s of polling (about 36000 requests), uptime 1165.7 s.
- The key codes show the Mac layer again, after the Win layer at 12:10, so
  the side switch works in both directions.

## 2026-12-04: runtime configuration (step 4)

Tool: `tools/k3via.py` (VIA protocol 9 over hidraw). Keycode numbers come
from `tools/keycodes.json`, generated by `tools/gen_keycodes.py` from the
pinned tree with the flags of the real build; this tree still uses the old
QMK keycode numbering (for example MO(1) = 0x5101, RGB_TOG = 0x5CC2,
MACRO00 = 0x5F12, RESET = 0x5C00).

- Read: protocol 0x0009, 4 layers, 16 macro slots in a 217-byte buffer. The
  keymap read from the keyboard matches `keymaps/via/keymap.c` and is stored
  as `keymap/factory-default.json`.
- Write test at 13:03: macro 0 = `k3 ok{KC_ENT}`, layer 3 (MAC_FN) [1,1] =
  MACRO00. Both read back correctly.
- Persistence (`recon/via-persistence-01.log`): cable replug at 13:05:32
  (clean enumeration this time), firmware uptime 3.2 s, key binding and
  macro unchanged.
- Playback: the user pressed Fn+1 on the Mac layer; evdev showed
  K 3 SPACE O K ENTER within 80 ms.
- Afterwards the keyboard was put back: `apply keymap/factory-default.json`
  and `macro clear`; a dry run shows no differences.
- Limits of this firmware: no RGB control over VIA (`id_lighting_*` is
  answered as unhandled), macros have no delay code, and every changed
  EEPROM byte costs a flash page erase (`apply` therefore writes differences
  only).
- usevia.app on the Mac with `via_ansi.json` has not been tried.

## 2026-12-04: port to sn32_develop (step 6, brought forward)

The user wants macros with a web interface, shortcuts and later per-key RGB,
and chose the newer branch as the base. Comparison of the two trees: develop
speaks VIA protocol 0x000D (macro delays, RGB matrix channel) where master
speaks 0x0009, and its SN32 USB driver no longer has the blanket flag clear.

### What the port consists of

`overlay/qmk_sn32_develop/keyboards/keychron/k3/rgb/v2/`:
- `optical_ansi/keyboard.json`: derived from `v2/optical_iso/keyboard.json`
  (same pins, features, animations list) with PID 0xFE04, LAYOUT_75_ansi and
  84 LEDs. LED 16 has y=13; the ISO file has y=0 there, which looks like a
  typo upstream.
- `optical_ansi/config.h` (LED count 84), `readme.md`.
- `optical_ansi/keymaps/default/keymap.c`: layer order as in the ISO port
  (MAC_BASE 0, MAC_FN 1, WIN_BASE 2, WIN_FN 3; media keys on the Mac F row,
  F keys on Fn). Differences from the ISO keymap: ANSI keys, Option/Command
  in Mac order on the Mac layer (as on sn32_master), KC_MCTL / KC_LPAD
  instead of raw 0xC1 / 0xC2, Mac snip is Shift+Cmd+4.
- `optical_ansi/keymaps/via/`: includes the default keymap, `VIA_ENABLE = yes`.
- `via_json/k3_ansi.json`: VIA v3 definition for usevia.app (untested).

`scripts/build-firmware.sh <master|develop> [keymap]` now handles both
trees: per-tree venv (`requirements-<tree>.lock`), overlay copy and
`patches/<tree>/`. The master patch moved to `patches/master/`.

### Offline checks

- Builds with the same toolchain (GCC 10.3), no compiler or linker warnings.
  Reproducible: `develop via` gave sha256
  `3d3f13ace7ff64bbc6dc0383a071eb9787a6c3cc532250abacab5db743b76bd9` three
  times, ISP checksum 0xa4b3. (`develop default`: f9d1513b...)
- Regression: `master via` still gives 0dd14c9c (the image on the keyboard)
  and `PATCHES=no master via` still gives c49d7531, both from a venv rebuilt
  out of `requirements-master.lock`.
- Image: 65536 bytes, vectors at 0x0, SP 0x20000300, reset 0x191, code and
  data end at 0xB496, 0xAAAA5555 at 0xFFFC, descriptor 3434:fe04 with
  bcdDevice 0x0100, ROM entry literal 0x1FFF0301 present.
- RAM is tight: 768 + 1536 stack, 1900 data, 3396 bss, 588 heap of 8192.
- The generated `g_led_config` (matrix-to-LED map, LED positions, flags) is
  identical, value for value, to the one in the sn32_master optical_ansi
  target that was verified on the keyboard. Matrix positions in the layout
  are exactly the 84 that the hardware measurement showed.
- Pins match the verified master target: matrix rows and columns, LED row
  pins, caps LED D4 active high, `MATRIX_INPUT_PRESSED_STATE 1` (optical).
  DIP switch pins are listed as D5, D6 with the OS switch at index 1, which
  is the same pin (D6) that master uses at index 0.
- EEPROM: wear leveling on embedded flash, 2048 bytes of backing store at
  the end of flash with the last 64-byte page (boot flag) left out, 1024
  logical bytes. No overlap with code. The 64 KiB image zero-fills that
  area, as on every SonixQMK develop flash for this MCU; the first boot has
  to consolidate it. Not verified on hardware.

### Risks of flashing it

- This exact image has never run on hardware. If it does not boot or does
  not enumerate, Fn+Esc is not available either. Bootmagic did not work on
  master and is unknown on develop. The BOOT pad is then the only way back
  into the ROM, and that path has not been tried on this keyboard.
- The LED driver differs from master (hardware PWM variant, board
  `SN_SN32F240B_PWM`), on the same pins as the optical ISO port.
- VIA settings are reset (nothing custom is stored at the moment).

### Flash of the develop port (13:33, with explicit go)

Log: `recon/flash-03-develop-port.log`. The user pressed Fn+Esc, the ROM came
up as 0c45:7040, `scripts/flash.sh isp build/develop/..._via.bin 3d3f13ac...`
programmed 1024 chunks, ROM checksum 0xa4b3 verified.

- 13:34:00 enumeration as 3434:fe04, bcdDevice 1.00, product "Keychron K3
  Optical ANSI", serial all zeros. Interfaces: boot keyboard, raw HID, shared
  (system, consumer, NKRO keyboard). No enumeration error.
- VIA: protocol 0x000D, 4 layers, 16 macro slots in 215 bytes, RGB matrix
  channel answers (brightness 255, effect 5, speed 127, hue 0, sat 255).
  The keymap read back equals the compiled keymap
  (`keymap/develop-default.json`).
- `id_switch_matrix_state` returns zeros on this firmware unless VIA is
  built insecure or unlocked, so `tools/keytest.py` can only use its evdev
  mode here.
- `tools/via_stress.py --count 30000`: all answered, 500 requests per
  second, worst latency 4.7 ms (`recon/via-stress-05-develop.log`). The USB
  driver of this branch does not have the blanket flag clear.
- First configured shortcut: MAC_FN [3,9] (Fn+L) = LCTL(LGUI(KC_Q)), which
  locks macOS. Stored in `keymap/current.json`.

## 2026-12-04: tools for the new firmware

- `tools/k3via.py` detects VIA protocol 9 or 13 and uses the matching
  keycode table (`tools/keycodes-master.json`, `tools/keycodes-develop.json`).
  New for protocol 13: macro delays (`{250}`), `rgb` (brightness, effect,
  speed, hue, saturation, save). `tools/gen_keycodes.py <tree>` also records
  the list of compiled RGB effects (23 on this build).
- Web configurator for Chrome (WebHID), single file `web/k3-config.html`,
  built by `tools/build_web.py` from `web/src/`: keys per layer with a
  shortcut builder and presets, 16 macros, lighting sliders, backup and
  restore. It speaks the same protocol code as the tests below.
- `tools/test_web_via.js --device`: the page's protocol layer (`via.js`)
  against the keyboard through hidraw: keymap identical to the Python CLI,
  macro and key write/read back/restore, RGB read, 200 queued requests in
  order. Offline part: 862 keycode values round-trip, 24 expressions and a
  macro encode identically to the Python CLI.
- `tools/test_web_page.js`: the bundled page inside jsdom with a stand-in
  for `navigator.hid` that forwards to hidraw: connect, 84 keys rendered,
  preset and shortcut builder assign and read back, bad input rejected,
  macro save and validation, lighting controls filled, no script errors.
- Not covered by these tests: real WebHID in Chrome, layout and styling.
  The page has not been opened in a browser yet.
- Replies to one process's VIA commands reach every open hidraw handle. Do
  not run two tools against the keyboard at the same time.

### Checks of the develop firmware with the user (14:02)

- The first attempt (`recon/verify-develop-01.log`) ended when the keyboard
  left the bus at 13:55:24; it came back at 14:00:34 and re-enumerated once
  more at 14:01:26-27 without an unplug gap. Cause of that second
  re-enumeration not known. The Fn+L binding was still there afterwards, so
  VIA settings survive a power cycle on this firmware too.
- Key test on the Win layer (`recon/keytest-04-develop-win.log`, evdev only):
  82 of 82 keys seen in 33 s, 82 key-down events for 82 distinct codes, one
  press per key. The one "press without release" is the last key pressed as
  the test ended. VIA answered afterwards, uptime 77.0 s.
- Fn and the Light key produce no key event and are not covered by this test.
- Caps Lock and bootloader (`recon/verify-develop-02.log`, 14:03): two Caps
  Lock presses registered and the script set the LED on and off (visual
  confirmation by the user pending). Fn+Esc at 14:03:55 brought up the ROM as
  0c45:7040; `-i` reports SN32F24XB, CS0, flash checksum 0x9ec2 (0xa4b3 right
  after flashing, changed by the EEPROM writes); `-u` returned to 3434:fe04
  two seconds later without an enumeration error. VIA answered, Fn+L binding
  intact.

### Confirmed by the user (14:1x)

- On the develop firmware the caps LED followed Caps Lock, the Light key
  switches the lighting off and on, Fn+Light steps through the effects.
- `web/k3-config.html` opened from a file in Chrome on the Mac: connected,
  lighting changed, a Mac lock shortcut assigned. The keyboard now has
  LCTL(LGUI(KC_Q)) on MAC_FN [0,14] (set from the Mac) and on MAC_FN [3,9]
  (set here); `keymap/current.json` holds this state.

## 2026-12-04: per-key colours (step 8)

- Firmware: `overlay/.../optical_ansi/keymaps/custom/` (default layout, VIA,
  RGB matrix effect PER_KEY). Two profiles of a 16-colour RGB palette plus a
  4-bit palette index per LED (90 bytes each) in VIA's custom config area.
  The host edits a RAM working copy over VIA custom channel 0 (value ids:
  1 info/profile, 2 palette, 3 keys, 4 enable) and saves explicitly.
  QK_USER_0 (PK_TOGG) toggles the effect, QK_USER_1 (PK_NEXT) selects the
  next profile. Default profile 1: palette entry 1 (red) on W A S D and the
  left/right arrows, everything else off. Protocol documented at the top of
  `keymap.c`.
- EEPROM: logical size 1280 (was 1024), backing store 2560 bytes starting at
  0xF5C0; the macro buffer grows with it.
- Image `build/develop/keychron_k3_rgb_v2_optical_ansi_custom.bin`: sha256
  `14320fb387663e65dd75b05346989d5c2c2e502e30e95caba967e482cc877b31`, ISP
  checksum 0xd5c9, two identical builds, no warnings. Code and data end at
  0xB896. RAM: 244 bytes of heap left (588 on the `via` keymap); nothing in
  the firmware calls malloc directly, newlib internals reference it.
- Page: "Colour per key" section in the Lighting tab (palette, paint by
  click or drag, profiles, preset, save); hidden when the firmware answers
  the info query as unhandled. `tools/test_web_via.js` and
  `tools/test_web_page.js` have per-key cases that run once such firmware is
  on the keyboard; on the current firmware they report the feature absent
  and everything else passes.
- Not flashed. Every flash zero-fills the EEPROM area, so the keymap and
  macros have to be restored from `keymap/current.json` afterwards.

### EEPROM consolidation delay

400 single-key writes over VIA: median reply 8 ms, one reply after 1.80 s
(write 250). That is the wear-leveling layer erasing and rewriting its
backing store when the write log is full; the main loop, and with it key
scanning, stands still for that time. The page and the CLI wait 5 s for a
reply since this was found (they used 1 s, which made a page test fail).

### Flash of the per-key image (14:17, with explicit go)

Log: `recon/flash-04-develop-custom.log`. Fn+Esc, ROM as 0c45:7040,
`scripts/flash.sh isp build/develop/..._custom.bin 14320fb3...`, ROM checksum
0xd5c9 verified, back as 3434:fe04 one second later.

- VIA: 16 macro slots in 289 bytes now. `keymap/current.json` applied (two
  keys) and RGB effect 9 set and saved, as before the flash.
- `tools/test_web_via.js --device`: per-key edit of the working copy, reload
  without saving, save across a profile switch, enable/disable switching the
  RGB matrix effect to 23 and back: all pass.
- `tools/test_web_page.js`: the per-key section of the page paints a key,
  edits a palette entry, applies the preset (8 keys) and drops unsaved
  changes on reload; no script errors.
- `tools/via_stress.py --count 10000`: all answered, worst latency 3.9 ms.
- Bug found: after the first boot both profiles were all zero (every key
  off). `keyboard_init()` calls `via_init()`, where the defaults were
  written, before `eeconfig_init()` formats the whole EEPROM. Fixed in
  source with `eeconfig_init_user()`; that image is sha256
  `022a7deff198b941ae58a05d9a91bb957b5cf095199ebf526affe3a630de97d0`
  (two identical builds) and has NOT been flashed. The keyboard still runs
  14320fb3; its profiles were set to the intended defaults from the host
  with `tools/k3via.py perkey` (profile 1: red on W A S D, left, right;
  profile 2: all white).
- New in the CLI: `k3via.py perkey` (profile, palette, keys, enable, save).
- Bound at runtime, in `keymap/current.json`: Fn+G = PK_TOGG and Fn+P =
  PK_NEXT on both Fn layers, next to the two Mac lock shortcuts.
- The per-key effect was switched on from the host at the end, profile 1,
  for the user to look at.

### Confirmed by the user and Shortcuts tab (14:3x)

- Per-key colours as seen by the user: red under W A S D and left/right,
  Fn+P switches to the white profile and back, Fn+G toggles the effect. The
  "Colour per key" section of the page works in Chrome on the Mac.
- The user missed keyboard shortcuts (such as locking the Mac) in the page.
  They were only reachable after clicking a key in the Keys tab. Added a
  Shortcuts tab: Mac and Windows actions, where each one currently sits
  ("Mac: Fn + L"), "Put on a key" with a key picker per layer, removal, a
  custom modifier-plus-key shortcut, and a list of other key combinations
  found on the keyboard. This reading of the remark is mine; not yet
  confirmed by the user.
- `tools/test_web_page.js` covers the tab against the keyboard: existing
  placements listed, a shortcut placed on Win Fn + 2 and removed again.
  Not yet opened in Chrome.

### Real-browser rendering and the "own shortcuts" remark (14:4x)

- The user clarified: the page version they used on the Mac gave them no
  way to make their own shortcut, which the first version did.
- `tools/shot_web.js` now renders the page in a headless Chromium
  (playwright-core, `third_party/_node/_browsers`) with `navigator.hid`
  bridged to hidraw, and takes screenshots. This is the first time the page
  was seen rendered on this machine.
- The version in question (commit a8035f8) rendered against the keyboard:
  no script or console errors, and after clicking a key the Keys tab shows
  the Shortcut section with the modifier checkboxes, key list and "Assign
  shortcut", as in the first version. The builder code did not change
  between those versions (`git diff d8c4c7e f723640 -- web/src/app.js`).
  So the cause of what the user saw is not found; it is not reproduced.
- The current page additionally has "Your own shortcut" on the Shortcuts
  tab, visible without selecting a key first. Windows shortcuts now show
  Win/Alt instead of Cmd/Opt. Screenshots in `docs/screenshots/`.

## 2026-12-04: redesign of the configurator

- The user wants the look and feel of the NuPhy app (they also own a NuPhy
  keyboard) and had no screenshots. NuPhyIO 2.0 (https://www.nuphy.io) has a
  demo mode at `https://drive.nuphy.io/?isDemoMode=true#/demoSelect`; opened
  in the local headless Chromium with the Air75 V3 ANSI and captured per tab.
  The captures are reference material in `build/reference/nuphy/` (ignored
  by git, not ours to redistribute).
- What is taken over: light grey ground, keyboard as an outline drawing with
  white keycaps and black contours, black pills for the selected state, a
  white bottom panel with folder tabs, categories on the left and choices as
  keycaps, one green signal colour. Not taken over: NuPhy's logo, typeface
  and icons. Typeface used: Manrope (available in Paper and on Google Fonts).
- Paper file "K3 Configurator" (in the Projects folder), artboard "Keys",
  1440 x 900: top bar with connection state, keyboard with a selected key,
  layer pills, selected-key card, bottom panel with tabs, categories, basic
  keys and the own-shortcut builder. Export: `docs/design/paper-keys.jpg`.
- The user approved this screen ("Ja dit is heel mooi. Implementeer dit").
  The other screens were not drawn in Paper first; they are built in code in
  the same language.

### Implementation (16:3x-16:5x)

- `web/src/index.html` and `web/src/app.js` rewritten; `web/src/via.js`
  (the VIA protocol layer) is unchanged. Sizes, colours, radii and type
  taken from the Paper export (`get_jsx`), not from the screenshot.
- Structure: the keyboard stays on top in every tab, with the layer pills
  and "Reset this layer" under it and a card beside it. The bottom panel has
  the tabs Keys, Shortcuts, Macros, Lighting, Backup.
  - One model for all assignments: a choice in the panel goes to the
    selected key; with no key selected it waits for the next key clicked
    (Escape or Cancel drops it). Buttons name their target ("Put on Fn + L").
  - Keys: categories on the left, choices as keycaps (black when the
    selected key has it), "Your own shortcut" always visible on the right.
    Selecting a key that holds a combination loads it into the builder.
  - Card: what the key does, its keycode, what the same key does with or
    without Fn (click to switch layer), "Restore default".
  - Fn layers draw keys that fall through faintly, with the legend of the
    layer below.
  - Shortcuts: ready-made lists for Mac and Windows, own combinations found
    on the keyboard under "Your own", where each one sits, remove per place.
  - Macros: slot list, one editor, memory use, "Put Mn on <key>".
  - Lighting: effects as chips, sliders; "Colour per key" turns the keyboard
    on top into the canvas and the layer pills into profile pills.
  - Not connected: keyboard drawn from the firmware defaults, greyed out,
    with the connect button in the card.
- New compared with the old page: "Reset this layer", "Restore default"
  (both from the embedded firmware defaults, `keymap/develop-default.json`;
  the custom keymap includes the default keymap, so they are the same),
  F13 to F24, short keycap names for the ready-made shortcuts (Lock, Snip).
  "Remove from this key" now restores the firmware default instead of always
  emptying the key.
- Differences from the Paper screen: "Restore default" where the design says
  "Clear this key" (an empty key on a base layer is a dead key; Special has
  "Layer below" and "Nothing" for that); the button under the builder names
  the key instead of "Put on the selected key"; a Function category was
  added. Light theme only; the old page followed the system dark mode.
- Typeface: Manrope, weights 500 to 800, Latin subset with arrows, 21 KB
  WOFF2 embedded as a data URI, so the page still needs no network.
  `tools/make_font.sh` rebuilds it from the google/fonts repository (source
  sha256 pinned). SIL OFL 1.1, no reserved font name; licence text in
  `web/src/fonts/OFL.txt`, notice in the page head.
- Page size: 140 KB (was 86 KB).

### What was checked, and what was not

- The keyboard was not attached to this machine during this work (kernel
  log: `usb 1-7: USB disconnect` at 15:03). Nothing was sent to it.
- `tools/fake_k3.js`: a simulated keyboard that answers the VIA commands
  `via.js` sends (keymap, macros, RGB matrix channel, per-key channel), from
  memory, starting from `keymap/current.json`. Its macro buffer size (300)
  and RGB start values are made up. `tools/test_web_page.js --fake` and
  `tools/shot_web.js --fake` use it.
- `node tools/test_web_page.js --fake`: passes. Covers the greyed-out
  start, connect, assigning from a chip, the builder, "Restore default",
  free-form input and its rejection, "Reset this layer", the waiting choice
  and Escape, placing and removing a shortcut, macro save, invalid macro
  and restore, effect change and back, painting, palette edit, preset and
  profile reload.
- `node tools/shot_web.js --fake`: no script or console errors in headless
  Chromium at 1440 x 900 and 1280 x 720. Screenshots in `docs/screenshots/`.
  Chromium is started with `--font-render-hinting=none`; with hinting it
  rounds every glyph advance to whole pixels and Manrope's narrow space
  (0.2 em) nearly disappears at 12 px. Chrome on macOS does not hint.
- Not checked: the new page against the real keyboard (the same test
  without `--fake`), in Chrome on the Mac, mouse drag painting in a real
  browser, download and restore of a backup file (jsdom has no
  `URL.createObjectURL`).

## 2026-12-05: desktop app for the Mac

The user asked for an app to start from the Desktop or Dock. It is an
Electron shell around the unchanged page; `web/k3-config.html` keeps working
in Chrome.

### What it is

- `desktop/main.js`: one window that loads the page from `file://`. No
  preload script, no Node in the page (`contextIsolation`, `sandbox`), no
  network use. Navigation and new windows are refused, every permission
  request other than HID is denied.
- Electron has no device chooser, so the main process answers
  `navigator.hid.requestDevice()` (`select-hid-device`): it picks the device
  with 3434:FE04 from the list, which Chromium has already narrowed to the
  page's filter (usage page 0xFF60, usage 0x61). With no K3 present it shows
  "Keyboard not found" and cancels the request.
- `setDevicePermissionHandler` allows 3434:FE04 for the page, so
  `getDevices()` returns the keyboard without a prior request and the page's
  existing reconnect code connects by itself at start.
- Single instance lock: two instances would both hold the raw HID interface
  and each would receive the other's replies. The same holds for the app and
  a Chrome tab with the page open at the same time; the lock cannot prevent
  that one.
- Closing the window quits the app.
- Page title changed from "K3 configurator" to "K3 Configurator" (it is the
  window title). No other change to the page.
- Icon: `desktop/icon.svg`, rendered by `tools/make_icon.js` to
  `desktop/icon.icns` (PNG entries, 32 to 1024 px).

### Build

Pinned in `desktop/package.json` and `desktop/package-lock.json`: Electron
45.6.1 (Chromium 156.0.8078.129), @electron/packager 20.3.1. Electron 45 has
no postinstall download; `npx install-electron` fetches the Linux binary used
by the test, checked against `checksums.json` in the npm package.

    (cd desktop && npm ci && npx install-electron)   # once
    tools/build_desktop.sh                            # arm64 and x64
    node tools/test_desktop.js

Output in `build/desktop/` (git-ignored):

| File | sha256 |
|------|--------|
| `K3-Configurator-1.0.0-mac-arm64.tar.gz` (121 MB) | 067a60030b13afb40b761c9ec6447e4e4a52316699e222665ff7457b5cde997a |
| `K3-Configurator-1.0.0-mac-x64.tar.gz` (125 MB) | b06b12b45f187eb71ba455abfba56db8e546caba8d95747c7d04f6b545f2b49f |

The archives are not byte-for-byte reproducible (tar stores timestamps).

Verified on the build output:

- Bundle id `local.k3-configurator`, version 1.0.0, category utilities,
  `LSMinimumSystemVersion` 13.0 (macOS Ventura or later), icon file identical
  to `desktop/icon.icns`.
- `app.asar` holds `main.js`, `k3-config.html` and a `package.json` without
  the build dependencies.
- Symlinks inside the frameworks survive in the archive.
- Signature state: the bundle has no `_CodeSignature` directory. The arm64
  binaries carry Electron's embedded ad-hoc signature (`LC_CODE_SIGNATURE`),
  the x64 binaries carry none. Signing needs macOS, so the archive contains
  `install.sh` (`desktop/install-mac.sh`): copy to /Applications, clear the
  quarantine flag, `codesign --force --deep --sign -`, verify.
- Packager warnings, both expected: no `.icon` (Icon Composer) file given, so
  only the `.icns` is used; the asar integrity digest cannot be embedded on
  Linux. The integrity fuse is off by default, so nothing checks that digest.

Install on the Mac:

    tar -xzf K3-Configurator-1.0.0-mac-arm64.tar.gz
    sh "K3 Configurator-darwin-arm64/install.sh"

### What was checked, and what was not

- `node tools/test_desktop.js` (Electron for Linux, ozone headless, no
  keyboard attached): passes. The page loads from `file://` as a secure
  context with WebHID and without Node; `getDevices()` is empty and Connect
  reaches the main process, which answers "Keyboard not found"; another
  permission (geolocation) reads as denied; navigation and `window.open` are
  refused; against the simulated keyboard the page connects and renders at
  1440 x 900 with no script or console errors; the backup download arrives in
  the main process and the saved file parses (the save dialog itself is
  bypassed in the test).
- `tools/test_web_via.js`, `tools/test_web_page.js --fake` and
  `tools/shot_web.js --fake` still pass after the title change.
- Not checked, because it needs the Mac or the keyboard: that the packaged
  app starts on macOS at all, `install.sh` (only `sh -n`), how the icon looks
  in the Dock, the real device path (`select-hid-device` with the K3 in the
  list, auto-connect at start, replug), the macOS HID backend under Electron
  (Chrome on the same Mac did reach the raw interface), the native save
  dialog for the backup, and `confirm()` dialogs.
- Assumed, not verified: that the raw interface needs no Input Monitoring
  permission on macOS (it did not in Chrome), and that the ad-hoc signature
  from `install.sh` is enough on the user's macOS version.

## 2026-12-05: publication on GitHub

The user asked for a public repository, provided nothing sensitive is in it.
Audit of all 27 commits before pushing:

- No credentials, keys, IP or MAC addresses, serial numbers. The macros in
  `keymap/current.json` are empty.
- Found and removed by rewriting the history (`git filter-branch`):
  - the author and committer e-mail address of every commit, replaced by the
    GitHub noreply address of the account;
  - the host name and the home directory of this machine in six `recon/`
    logs (kernel log lines and Python tracebacks), replaced by `host` and
    `/home/user/`;
  - `tools/__pycache__/k3via.cpython-314.pyc`, tracked in 14 early commits,
    which held the home directory path. Found only when the search was
    repeated with binary files included;
  - Keychron's stock firmware (four updater downloads, two extracted images)
    and saved copies of two keychron.com pages. Not sensitive, but Keychron's
    to distribute. The `SHA256SUMS` files stay; `scripts/fetch-stock.sh`
    downloads the updaters from Keychron's CDN, extracts the images and
    checks all six files against those sums. Run from an empty directory on
    2026-12-05: all six match.
- All commit hashes changed with the rewrite. The two places in this file
  that named commits were updated. Image hashes are unaffected.
- The history from before the rewrite is kept locally in
  `build/backup/keychron-before-publication.bundle` (git-ignored).
- Added `LICENSE` (GPL-2.0-or-later, the text from the pinned QMK tree) and
  a README.

## 2026-12-07: the page follows the window size

The user asked for the content to be responsive in the desktop app. Before
the change (measured with the new `tools/check_layout.js`): the key unit was
clamped to 40..60 px, so in a 2560 x 1412 window the keyboard stayed 988 px
wide and the panel 470 px high with empty space between them; below about
1000 x 730 the page scrolled; the app window could not be made smaller than
1000 x 752.

### What changed

All of it is CSS in `web/src/index.html`, plus the window limits in
`desktop/main.js`. No change to `web/src/app.js` or `web/src/via.js`.

- Key unit `--u`: no longer capped at 60 px. Up to 60 px it takes the height
  the panel can spare, the panel then grows to its design height, and from a
  window height of 900 px on the keys take half of what is added (cap 96 px).
  In width it takes what is left beside the card.
- Windows larger than the 1440 x 900 design enlarge the whole interface with
  CSS `zoom` on `#app`: factor `0.4 + 0.6 * min(width/1440, height/900)`,
  between 1 and 1.4. Text and controls grow with the keyboard, less than
  proportionally. `--vw`, `--vh` and `--u` are registered as lengths
  (`@property`) so they are computed once on the root in real pixels; the
  ratio of two lengths is taken with `tan(atan2(a, b))`.
- The keyboard is centred in the height the panel leaves over (auto margins
  on `.stage`; the `.spacer` element is gone). The panel grows to
  `max(470px, 7.8 * --u, half the window height)`.
- Panel minimum 308 px (was 330 px): at that height the shortcut builder
  still fits without scrolling. Where a side column does scroll, its main
  button stays in view (`position: sticky`).
- Below 984 px width the card no longer fits beside the keys. It becomes a
  strip under the keyboard, as wide as the board; the top bar and gaps are
  tighter; the category and builder columns are narrower.
- Shortcut rows switch to two lines when their column is under 560 px wide
  (container query). At 1000 px window width the "Put on ..." button used to
  stick out of its row; the layout check found that.
- Desktop app 1.1.0: minimum page area 720 x 776 (`MIN_CONTENT`), start size
  1440 x 900 or the screen's work area if that is smaller. The minimum is set
  as page area plus the frame the window reports.

At the design size nothing moved: the eleven boxes measured at 1440 x 900
(top bar, stage, board, card, row under the board, panel and its columns,
the builder's button) have the same position and size as before. A pixel
comparison of the five tabs against the previous page differs in at most 164
of 1,296,000 pixels per tab, by at most 20 levels of 255. Two runs of the
unchanged page differ from each other by up to 173 pixels, so this is within
the renderer's own run-to-run noise; the differences were not attributed
pixel by pixel.

### Smallest sizes

| Layout | Smallest window without scrolling |
|--------|-----------------------------------|
| Wide (card beside the keys, 984 px and wider) | 984 x 710 |
| Narrow (card as a strip, under 984 px) | 692 x 774 |

Below these the keys would have to go under 40 px, where four-letter labels
no longer fit at 8 px type; the page scrolls instead. The app's minimum is a
single rectangle, 720 x 776, so a wide window cannot be made as low as the
page would allow (710).

### What was checked, and what was not

- `node tools/check_layout.js`: headless Chromium, simulated keyboard, 21
  window sizes from 692 x 774 to 3440 x 1340, every tab at each, both before
  and after connecting. For each it checks that the page does not scroll,
  that no element lies outside the window unless it is inside a scrolling
  box, that no element sticks out of its parent, and that no label is clipped
  by its own box. All pass. Screenshots: `docs/screenshots/narrow-window.png`
  (720 x 776) and `large-window.png` (2560 x 1412).
- `node tools/test_desktop.js`: the same checks inside Electron 45.6.1 for
  Linux after `setContentSize` to 720 x 776, 984 x 776, 1440 x 900 and
  1900 x 1150: pass, so Chromium 156 handles `zoom`, `@property` and
  `atan2` the same way as the headless shell. The minimum the shell sets
  reads back as 720 x (776 + frame).
- `tools/test_web_via.js`, `tools/test_web_page.js --fake`,
  `tools/shot_web.js --fake`: pass.
- Not checked: anything on macOS. In particular that dragging the window
  edge stops at the minimum (on Linux a programmatic resize below the
  minimum was not refused, so the test only reads the value back), the start
  size on a screen smaller than 1440 x 900, full screen, and how the native
  popups (`select`, colour picker) look inside the enlarged page. The real
  keyboard was not attached; nothing was sent to it.
- Assumed: the Chrome on the user's Mac is recent enough for `zoom` as now
  specified (Chrome 128), `atan2` on lengths (111) and container queries
  (105). The first version of this page worked there in December 2026, so
  that Chrome is far newer than any of these.

Archives, in `build/desktop/` (git-ignored):

| File | sha256 |
|------|--------|
| `K3-Configurator-1.1.0-mac-arm64.tar.gz` (121 MB) | 8a79b10aea3b18724cee2793b9ceb14874934c8d84ced09379dcd29301cbd5f7 |
| `K3-Configurator-1.1.0-mac-x64.tar.gz` (125 MB) | 3eef49e987e33d877f866596b9d8f8bbdad9570a47d33015ac80c5413a2f85e5 |

Install as before; `install.sh` replaces the 1.0.0 app when it is not
running.
