#!/usr/bin/env bash
# Build web/src/fonts/manrope-subset.woff2, the typeface embedded in the page.
#
# Manrope (SIL Open Font License 1.1, no reserved font name) is downloaded from
# the google/fonts repository, cut down to the weights and characters the page
# uses, and stored as WOFF2. The result is committed, so this only has to run
# again to change the character set.
#
# Needs curl and uv (fonttools and brotli are fetched into a throwaway venv).
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
out="$root/web/src/fonts"
src_url='https://github.com/google/fonts/raw/main/ofl/manrope/Manrope%5Bwght%5D.ttf'
src_sha256='3ae11c49db0455a3cc33e37d380f20fdb8c7f8b41dc07625c177e3d87a9d6ae6'
license_url='https://github.com/google/fonts/raw/main/ofl/manrope/OFL.txt'

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
curl -sSL -o "$work/Manrope.ttf" "$src_url"
echo "$src_sha256  $work/Manrope.ttf" | sha256sum -c -
curl -sSL -o "$out/OFL.txt" "$license_url"

cd "$work"
# Weights 500 to 800 only; Basic Latin, Latin-1, dashes, quotes, ellipsis, arrows.
uv run -q --with 'fonttools==4.55.3' --with 'brotli==1.1.0' \
  fonttools varLib.instancer Manrope.ttf wght=500:800 -o Manrope-500-800.ttf
uv run -q --with 'fonttools==4.55.3' --with 'brotli==1.1.0' \
  pyftsubset Manrope-500-800.ttf \
  --unicodes='U+0020-007E,U+00A0-00FF,U+2013,U+2014,U+2018-201D,U+2026,U+2190-2193' \
  --layout-features='kern,liga,calt,tnum' --name-IDs='*' --flavor=woff2 --output-file="$out/manrope-subset.woff2"
ls -l "$out/manrope-subset.woff2"
sha256sum "$out/manrope-subset.woff2"
