#!/usr/bin/env bash
# Download Keychron's stock firmware for the K3 optical RGB ANSI and extract
# the raw flash images, for comparison and for going back to stock.
#
# Usage: scripts/fetch-stock.sh [directory]        (default: stock/)
#
# The firmware is Keychron's and is not part of this repository; only its
# SHA-256 sums are (stock/*/SHA256SUMS). Files already present are kept. Every
# file, downloaded or extracted, must match its recorded sum or the script
# fails. Links as listed on 2026-12-04 at
#   https://www.keychron.com/pages/firmware-for-k3-us-keyboard
#   https://www.keychron.com/pages/backlight-firmware-for-k3-ansi-keyboard
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
dir=${1:-$root/stock}
cdn=https://cdn.shopify.com/s/files/1/0059/0630/1017/files

fetch() { # <subdirectory> <file name> <version query>
  local target=$dir/$1/$2
  [ -f "$target" ] || curl -fL --retry 3 -o "$target" "$cdn/$2?v=$3"
}

fetch k3-optical-rgb-v1.10 Wins-K3-A2-84K-RGB-OA-US-V1.10_fun.exe.zip 1612004974
fetch k3-optical-rgb-v1.10 Mac-K3-A2-84K-RGB-OA-US-V1.10_fun.zip 1612005035
fetch k3-optical-rgb-backlight-update K3-A2-84K-RGB-OA-US-optical-version_V1.17_20210709.exe 1629103271
fetch k3-optical-rgb-backlight-update K3-A2-84K-RGB-OA-US-optical-version-V1.18_20210807.zip 1629103423

# The Windows updaters hold the 64 KiB image unencrypted; they are parsed,
# never run.
extract() { # <subdirectory> <updater> <image>
  [ -f "$dir/$1/$3" ] || python3 -I "$root/scripts/extract-stock-image.py" "$dir/$1/$2" "$dir/$1/$3"
}
extract k3-optical-rgb-v1.10 Wins-K3-A2-84K-RGB-OA-US-V1.10_fun.exe.zip K3-optical-rgb-ansi-V1.10.stock.bin
extract k3-optical-rgb-backlight-update K3-A2-84K-RGB-OA-US-optical-version_V1.17_20210709.exe K3-optical-rgb-ansi-V1.17.stock.bin

for sub in k3-optical-rgb-v1.10 k3-optical-rgb-backlight-update; do
  (cd "$dir/$sub" && sha256sum -c SHA256SUMS)
done
