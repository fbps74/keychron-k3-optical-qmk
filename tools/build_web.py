#!/usr/bin/env python3
"""Bundle web/src into the single self-contained page web/k3-config.html.

The page talks to the keyboard over WebHID, so it has to be opened in Chrome
or Edge from a file, localhost or https. It needs no server and no network.
"""
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def read(*parts):
    with open(os.path.join(ROOT, *parts)) as f:
        return f.read()


def main():
    table = json.loads(read("tools", "keycodes-develop.json"))
    table = {key: table[key] for key in ("keycodes", "aliases", "rgb_effects")}
    page = read("web", "src", "index.html")
    for marker, content in (
        ("/*__TABLE__*/null", json.dumps(table, separators=(",", ":"))),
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
