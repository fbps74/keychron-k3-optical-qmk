#!/usr/bin/env bash
# Flash a firmware image to the Keychron K3 V2 optical ANSI with SonixFlasherC.
#
# Usage: scripts/flash.sh <mode> <image.bin> <expected-sha256>
#
#   mode stock : keyboard runs Keychron stock firmware (05ac:024f). Sends the
#                hfd magic, the boot ROM then answers on the same USB device.
#   mode isp   : keyboard is in the boot ROM after reset (0c45:7040), reached
#                via QK_BOOT (Fn+Esc), bootmagic (Esc held while plugging in)
#                or the BOOT pad.
#
# This WRITES to the keyboard. Run it only after an explicit go for that
# specific image. Guards:
#   - the image must be exactly 64 KiB, match the given SHA-256, have a
#     Cortex-M vector table and the Sonix boot flag 0xAAAA5555 at 0xFFFC
#   - exactly one USB device with the expected VID:PID must be attached
#   - the flasher gets a temporary copy (it pads its input file in place)
# The offset is 0 (flasher default); see NOTES.md.
set -euo pipefail

mode="${1:?mode: stock|isp}"
image="${2:?image.bin}"
want_sha="${3:?expected sha256}"

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
flasher="$root/third_party/SonixFlasherC/sonixflasher"
[ -x "$flasher" ] || { echo "build the flasher first: scripts/build-flasher.sh" >&2; exit 1; }

case "$mode" in
    stock) vidpid="05ac:024f"; reboot=(-r hfd) ;;
    isp)   vidpid="0c45:7040"; reboot=() ;;
    *) echo "unknown mode: $mode" >&2; exit 1 ;;
esac

have_sha="$(sha256sum "$image" | cut -d' ' -f1)"
[ "$have_sha" = "$want_sha" ] || { echo "sha256 mismatch: $have_sha" >&2; exit 1; }
[ "$(stat -c %s "$image")" -eq 65536 ] || { echo "image is not 64 KiB" >&2; exit 1; }
python3 -I - "$image" <<'EOF'
import struct, sys
img = open(sys.argv[1], "rb").read()
sp, reset = struct.unpack_from("<2I", img, 0)
flag = struct.unpack_from("<I", img, 0xFFFC)[0]
ok = 0x20000000 < sp <= 0x20002000 and reset & 1 and reset < 0x10000 and flag == 0xAAAA5555
sys.exit(0 if ok else "image fails the vector table / boot flag check")
EOF

count="$(lsusb -d "$vidpid" | wc -l)"
[ "$count" -eq 1 ] || { echo "expected exactly one $vidpid device, found $count" >&2; exit 1; }

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
cp "$image" "$tmp/image.bin"

echo "flashing $image ($have_sha) to $vidpid, offset 0"
"$flasher" -v "${vidpid/:/\/}" "${reboot[@]}" -f "$tmp/image.bin"
