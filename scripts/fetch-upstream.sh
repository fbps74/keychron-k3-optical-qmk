#!/usr/bin/env bash
# Fetch the upstream sources listed in upstream.lock into third_party/ at the
# pinned commits. Submodules are NOT fetched here; the build script does that
# for the tree it builds.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
mkdir -p "$root/third_party"

grep -vE '^\s*(#|$)' "$root/upstream.lock" | while read -r name url commit _ref; do
    dir="$root/third_party/$name"
    if [ ! -d "$dir/.git" ]; then
        git init --quiet "$dir"
        git -C "$dir" remote add origin "$url"
    fi
    if [ "$(git -C "$dir" rev-parse --verify --quiet HEAD || true)" != "$commit" ]; then
        git -C "$dir" fetch --quiet --depth 1 origin "$commit"
        git -C "$dir" checkout --quiet --detach FETCH_HEAD
    fi
    printf '%-18s %s\n' "$name" "$(git -C "$dir" rev-parse HEAD)"
done
