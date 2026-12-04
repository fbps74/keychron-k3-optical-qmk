#!/usr/bin/env python3
"""Bundle web/src into the single self-contained page web/k3-config.html.

The page talks to the keyboard over WebHID, so it has to be opened in Chrome
or Edge from a file, localhost or https. It needs no server and no network:
the keycode table, the firmware's default keymap and the typeface are embedded.

The default keymap comes from keymap/develop-default.json, an export taken
from the keyboard right after a flash. The page uses it for "Reset this
layer" and "Restore default", so export it again when the firmware's keymap
changes.
"""
import base64
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def read(*parts, binary=False):
    with open(os.path.join(ROOT, *parts), "rb" if binary else "r") as f:
        return f.read()


def main():
    table = json.loads(read("tools", "keycodes-develop.json"))
    table = {key: table[key] for key in ("keycodes", "aliases", "rgb_effects")}
    defaults = list(json.loads(read("keymap", "develop-default.json"))["layers"].values())
    font = base64.b64encode(read("web", "src", "fonts", "manrope-subset.woff2", binary=True)).decode()
    page = read("web", "src", "index.html")
    for marker, content in (
        ("__FONT_BASE64__", font),
        ("/*__TABLE__*/null", json.dumps(table, separators=(",", ":"))),
        ("/*__DEFAULTS__*/null", json.dumps(defaults, separators=(",", ":"))),
        ("/*__VIA_JS__*/", read("web", "src", "via.js")),
        ("/*__APP_JS__*/", read("web", "src", "app.js")),
    ):
        assert page.count(marker) == 1, marker
        assert "</script>" not in content, marker
        page = page.replace(marker, content)
    out = os.path.join(ROOT, "web", "k3-config.html")
    with open(out, "w") as f:
        f.write(page)
    print(f"{out}: {len(page)} bytes")


if __name__ == "__main__":
    main()
