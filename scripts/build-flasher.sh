#!/usr/bin/env bash
# Build third_party/SonixFlasherC (libusb backend) without root.
#
# If pkg-config knows libusb-1.0, the upstream Makefile is used as is.
# Otherwise the libusb development headers are downloaded with
# `apt-get download` (no root needed), unpacked into third_party/_hostdeps and
# the binary is linked against the system libusb-1.0.so.0.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
src="$root/third_party/SonixFlasherC"
[ -d "$src" ] || { echo "run scripts/fetch-upstream.sh first" >&2; exit 1; }

make -C "$src" PKG_CONFIG=true clean >/dev/null

if command -v pkg-config >/dev/null && pkg-config --exists libusb-1.0; then
    make -C "$src" BACKEND=libusb
else
    deps="$root/third_party/_hostdeps"
    if [ ! -f "$deps/root/usr/include/libusb-1.0/libusb.h" ]; then
        mkdir -p "$deps/debs"
        (cd "$deps/debs" && apt-get download libusb-1.0-0-dev)
        for deb in "$deps"/debs/*.deb; do dpkg -x "$deb" "$deps/root"; done
    fi
    lib="$(ldconfig -p | awk '/libusb-1\.0\.so\.0 / {print $NF; exit}')"
    [ -n "$lib" ] || { echo "libusb-1.0.so.0 not installed" >&2; exit 1; }
    make -C "$src" BACKEND=libusb PKG_CONFIG=true \
        PKG_CFLAGS="-O2 -I$deps/root/usr/include/libusb-1.0" PKG_LIBS="$lib"
fi

"$src/sonixflasher" -V
