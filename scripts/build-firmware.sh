#!/usr/bin/env bash
# Build SonixQMK firmware for the Keychron K3 V2 optical ANSI, rootless.
#
# Usage: scripts/build-firmware.sh <master|develop> [keymap]   (default keymap: via)
#
#   master   sn32_master, keychron/k3/rgb/optical_ansi (upstream target)
#   develop  sn32_develop, keychron/k3/rgb/v2/optical_ansi (our port, taken
#            from overlay/qmk_sn32_develop)
#
# Uses only pinned inputs:
#   - the QMK tree and its submodules (upstream.lock)
#   - Arm GNU Toolchain 10.3-2021.10 (toolchain.lock)
#   - a Python venv with the packages in requirements-<tree>.lock (needs `uv`)
#   - overlay/qmk_sn32_<tree>/ (files copied into the tree) and
#     patches/<tree>/<qmk|chibios-contrib>/*.patch; PATCHES=no skips both
# Output: build/<tree>/<target>_<keymap>.bin plus ELF, map and build log.
#
# The target per tree is fixed. Images for other K3 variants must never reach
# the flasher, so this script does not take a keyboard argument.
set -euo pipefail

tree="${1:?usage: build-firmware.sh <master|develop> [keymap]}"
KEYMAP="${2:-via}"
case "$tree" in
    master)  KEYBOARD=keychron/k3/rgb/optical_ansi;    python=3.11 ;;
    develop) KEYBOARD=keychron/k3/rgb/v2/optical_ansi; python=3.12 ;;
    *) echo "unknown tree: $tree" >&2; exit 1 ;;
esac

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tp="$root/third_party"
qmk="$tp/qmk_sn32_$tree"
out="$root/build/$tree"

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
venv="$tp/_venv_$tree"
if [ ! -x "$venv/bin/qmk" ]; then
    uv venv --python "$python" "$venv"
    uv pip install --python "$venv/bin/python" -r "$root/requirements-$tree.lock"
fi

# --- sources -----------------------------------------------------------------
[ -d "$qmk/.git" ] || "$root/scripts/fetch-upstream.sh"
git -C "$qmk" submodule update --init --recursive --depth 1 \
    lib/chibios lib/chibios-contrib lib/printf lib/lufa lib/vusb

# --- overlay and patches -----------------------------------------------------
# Always start from the pinned trees.
git -C "$qmk" checkout --quiet -- .
git -C "$qmk" clean --quiet -fd -- keyboards/keychron/k3
git -C "$qmk/lib/chibios-contrib" checkout --quiet -- .
if [ "${PATCHES:-yes}" = yes ]; then
    if [ -d "$root/overlay/qmk_sn32_$tree" ]; then
        echo "copying overlay/qmk_sn32_$tree"
        cp -r "$root/overlay/qmk_sn32_$tree/." "$qmk/"
    fi
    shopt -s nullglob
    for p in "$root/patches/$tree"/qmk/*.patch; do
        echo "applying ${p#"$root"/}"; git -C "$qmk" apply "$p"
    done
    for p in "$root/patches/$tree"/chibios-contrib/*.patch; do
        echo "applying ${p#"$root"/}"; git -C "$qmk/lib/chibios-contrib" apply "$p"
    done
    shopt -u nullglob
fi
[ -d "$qmk/keyboards/$KEYBOARD" ] || { echo "target $KEYBOARD missing in tree" >&2; exit 1; }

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
