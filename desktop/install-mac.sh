#!/bin/sh
# Install K3 Configurator.app on this Mac.
#
#   sh install.sh [destination folder]        default: /Applications
#
# The app is packaged on Linux, where it cannot be code signed: renaming the
# Electron bundle leaves Electron's own signature no longer matching it. This
# script copies the app, drops the download quarantine flag and signs the copy
# ad hoc (no developer identity, valid on this Mac only), which is what macOS
# needs to start it without complaint.
set -eu

app="K3 Configurator.app"
bundle_id="local.k3-configurator"
here=$(cd "$(dirname "$0")" && pwd)
dest=${1:-/Applications}

[ "$(uname -s)" = Darwin ] || { echo "This script is for macOS." >&2; exit 1; }
[ -d "$here/$app" ] || { echo "$app not found next to this script." >&2; exit 1; }
[ -d "$dest" ] || { echo "$dest is not a folder." >&2; exit 1; }

if [ "$(uname -m)" = x86_64 ] && file "$here/$app/Contents/MacOS/K3 Configurator" | grep -q arm64; then
  echo "This build is for Apple silicon. Use the x64 archive on an Intel Mac." >&2
  exit 1
fi

if [ -e "$dest/$app" ]; then
  found=$(/usr/libexec/PlistBuddy -c "Print :CFBundleIdentifier" "$dest/$app/Contents/Info.plist" 2>/dev/null || true)
  if [ "$found" != "$bundle_id" ]; then
    echo "$dest/$app exists and is not this app; not touching it." >&2
    exit 1
  fi
  if pgrep -xq "K3 Configurator"; then
    echo "K3 Configurator is running. Quit it first." >&2
    exit 1
  fi
  rm -rf "$dest/$app"
fi

ditto "$here/$app" "$dest/$app"
xattr -cr "$dest/$app"
codesign --force --deep --sign - "$dest/$app"
codesign --verify --deep --strict "$dest/$app"
echo "Installed $dest/$app"
echo "Start it from Finder or Launchpad; to keep it in the Dock, right-click its Dock icon > Options > Keep in Dock."
