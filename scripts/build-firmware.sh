#!/usr/bin/env bash
# Build SonixQMK firmware for the Keychron K3 V2 optical ANSI, rootless.
#
# Usage: scripts/build-firmware.sh [keymap]      (default keymap: via)
#
# Uses only pinned inputs:
#   - QMK tree third_party/qmk_sn32_master (upstream.lock) and its submodules
#   - Arm GNU Toolchain 10.3-2021.10 (toolchain.lock)
#   - Python 3.11 venv with the packages in requirements.lock (needs `uv`)
#   - the overlay patches in patches/ (skipped with PATCHES=no)
# Output: build/<target>_<keymap>.bin plus the ELF, map and build log.
#
# The target is fixed. Images for other K3 variants must never reach the
# flasher, so this script does not take a keyboard argument.
set -euo pipefail

KEYBOARD=keychron/k3/rgb/optical_ansi
KEYMAP="${1:-via}"

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tp="$root/third_party"
qmk="$tp/qmk_sn32_master"
out="$root/build"

# --- toolchain ---------------------------------------------------------------
read -r tc_url tc_sha256 tc_dir < <(grep -vE '^\s*(#|$)' "$root/toolchain.lock")
tc="$tp/_toolchain"
if [ ! -x "$tc/$tc_dir/bin/arm-none-eabi-gcc" ]; then
    mkdir -p "$tc"
    tarball="$tc/$(basename "$tc_url")"
    [ -f "$tarball" ] || curl -fSL --retry 3 -o "$tarball" "$tc_url"
    echo "$tc_sha256  $tarball" | sha256sum -c -
    tar -xjf "$tarball" -C "$tc"
fi

# --- python ------------------------------------------------------------------
venv="$tp/_venv"
if [ ! -x "$venv/bin/qmk" ]; then
    uv venv --python 3.11 "$venv"
    uv pip install --python "$venv/bin/python" -r "$root/requirements.lock"
fi

# --- sources -----------------------------------------------------------------
[ -d "$qmk/.git" ] || "$root/scripts/fetch-upstream.sh"
git -C "$qmk" submodule update --init --recursive --depth 1 \
    lib/chibios lib/chibios-contrib lib/printf lib/lufa lib/vusb lib/googletest
[ -d "$qmk/keyboards/$KEYBOARD" ] || { echo "target $KEYBOARD missing in tree" >&2; exit 1; }

# --- overlay patches ---------------------------------------------------------
# Always start from the pinned trees, then apply patches/<tree>/*.patch.
# PATCHES=no builds the unmodified upstream sources (the original baseline).
git -C "$qmk" checkout --quiet -- .
git -C "$qmk/lib/chibios-contrib" checkout --quiet -- .
if [ "${PATCHES:-yes}" = yes ]; then
    shopt -s nullglob
    for p in "$root"/patches/qmk/*.patch; do
        echo "applying ${p#"$root"/}"; git -C "$qmk" apply "$p"
    done
    for p in "$root"/patches/chibios-contrib/*.patch; do
        echo "applying ${p#"$root"/}"; git -C "$qmk/lib/chibios-contrib" apply "$p"
    done
    shopt -u nullglob
fi

# --- build -------------------------------------------------------------------
export PATH="$tc/$tc_dir/bin:$venv/bin:$PATH"
export QMK_HOME="$qmk"
target="${KEYBOARD//\//_}_${KEYMAP}"
mkdir -p "$out"

# SKIP_VERSION=yes keeps the build date and git hash out of the image, so the
# same inputs give the same binary.
make -C "$qmk" clean >/dev/null
make -C "$qmk" "$KEYBOARD:$KEYMAP" SKIP_VERSION=yes VERBOSE=true 2>&1 | tee "$out/$target.build.log"

cp "$qmk/$target.bin" "$out/$target.bin"
cp "$qmk/.build/$target.elf" "$qmk/.build/$target.map" "$out/"
(cd "$out" && sha256sum "$target.bin")
