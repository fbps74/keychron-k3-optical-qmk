#!/usr/bin/env bash
# Build the macOS desktop app: an Electron shell around web/k3-config.html.
#
#   tools/build_desktop.sh [arch ...]          default: arm64 x64
#
# Output, per architecture, in build/desktop/:
#   K3 Configurator-darwin-<arch>/             the app, install.sh, licences
#   K3-Configurator-<version>-mac-<arch>.tar.gz
#
# Electron and the packager are pinned in desktop/package-lock.json. The
# packager downloads the macOS Electron build and checks it against the
# SHASUMS256 file of that release. The result is not code signed (that needs
# macOS); install.sh inside the archive signs it ad hoc on the Mac.
#
# Needs: Node >= 22.12, python3, and once: (cd desktop && npm ci)
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
out=$root/build/desktop
stage=$out/stage
name="K3 Configurator"
archs=("$@")
[ ${#archs[@]} -gt 0 ] || archs=(arm64 x64)

cd "$root"
python3 tools/build_web.py
[ -f desktop/icon.icns ] || node tools/make_icon.js
version=$(node -p "require('./desktop/package.json').version")
electron=$(node -p "require('./desktop/node_modules/electron/package.json').version")

# What goes into the app: the main process, the page, and a package.json
# without the build-time dependencies.
rm -rf "$stage"
mkdir -p "$stage"
cp desktop/main.js web/k3-config.html "$stage/"
node -e '
  const { name, productName, version, description, main } = require("./desktop/package.json");
  require("fs").writeFileSync(process.argv[1], JSON.stringify({ name, productName, version, description, main }, null, 2) + "\n");
' "$stage/package.json"

arch_list=$(IFS=,; echo "${archs[*]}")
(cd desktop && npx --no-install electron-packager "$stage" "$name" \
  --platform=darwin --arch="$arch_list" --electron-version="$electron" \
  --out="$out" --overwrite --icon=icon.icns \
  --app-bundle-id=local.k3-configurator --app-version="$version" \
  --app-category-type=public.app-category.utilities)

for arch in "${archs[@]}"; do
  dir="$name-darwin-$arch"
  cp desktop/install-mac.sh "$out/$dir/install.sh"
  archive="$out/K3-Configurator-$version-mac-$arch.tar.gz"
  tar -C "$out" -czf "$archive" "$dir"
  shasum -a 256 "$archive"
done
