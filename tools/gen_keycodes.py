#!/usr/bin/env python3
"""Generate tools/keycodes-<tree>.json from a pinned QMK tree.

Usage: gen_keycodes.py <master|develop>

Keycode numbers differ between QMK versions (sn32_master predates the 2022
renumbering and speaks VIA protocol 9, sn32_develop speaks protocol 13), so
each table is derived from the headers of the tree the firmware is built
from, preprocessed with the flags of the actual build. Run
scripts/build-firmware.sh <tree> first.

Output: {"keycodes": {name: value}, "aliases": {alias: canonical name},
         "rgb_effects": [effect name by effect number]}
"""
import json
import os
import re
import shlex
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TOOLCHAIN = os.path.join(ROOT, "third_party", "_toolchain", "gcc-arm-none-eabi-10.3-2021.10", "bin")
TREES = {
    "master": {
        "source": "SonixQMK sn32_master 917a76c, keychron/k3/rgb/optical_ansi:via",
        "obj": "obj_keychron_k3_rgb_optical_ansi_via",
        "enums": ("hid_keyboard_keypad_usage", "internal_special_keycodes", "mouse_keys",
                  "quantum_keycodes", "via_keycodes", "user_keycodes"),
        "alias_headers": ("quantum/keycode.h", "quantum/quantum_keycodes.h"),
    },
    "develop": {
        "source": "SonixQMK sn32_develop c9f3803, keychron/k3/rgb/v2/optical_ansi:custom",
        "obj": "obj_keychron_k3_rgb_v2_optical_ansi_custom",
        "enums": ("qk_keycode_ranges", "qk_keycode_defines"),  # aliases are enum members here
        "alias_headers": ("quantum/quantum_keycodes.h",),
        # Keycodes handled by the custom keymap (keymaps/custom/keymap.c).
        "extra_aliases": {"PK_TOGG": "QK_USER_0", "PK_NEXT": "QK_USER_1"},
    },
}
STUB = '#include QMK_KEYBOARD_H\n#include "dynamic_keymap.h"\n#include "via.h"\n'
if len(sys.argv) != 2 or sys.argv[1] not in TREES:
    sys.exit(__doc__)
TREE = sys.argv[1]
QMK = os.path.join(ROOT, "third_party", f"qmk_sn32_{TREE}")
CFLAGS = os.path.join(QMK, ".build", TREES[TREE]["obj"], "cflags.txt")
ENUMS = TREES[TREE]["enums"]
ALIAS_HEADERS = TREES[TREE]["alias_headers"]


def preprocess():
    flags = [f for f in shlex.split(open(CFLAGS).read()) if not f.startswith(("-M", "-Wa,"))]
    with tempfile.TemporaryDirectory() as tmp:
        stub = os.path.join(tmp, "stub.c")
        with open(stub, "w") as f:
            f.write(STUB)
        gcc = os.path.join(TOOLCHAIN, "arm-none-eabi-gcc")
        return subprocess.run([gcc, "-E", "-P", *flags, stub], cwd=QMK, check=True,
                              capture_output=True, text=True).stdout


def parse_enums(source):
    """Evaluate every enum in order (they reference each other's members);
    return all members and the members of the keycode enums."""
    values, keycodes = {}, {}
    for match in re.finditer(r"enum\s*(\w*)\s*\{(.*?)\}", source, re.S):
        enum, body = match.groups()
        current = -1
        try:
            for entry in body.split(","):
                entry = entry.strip()
                if not entry:
                    continue
                name, _, expr = (part.strip() for part in entry.partition("="))
                if expr:
                    expr = re.sub(r"\b([A-Za-z_]\w*)\b", lambda m: str(values[m.group(1)]), expr)
                    current = eval(expr, {"__builtins__": {}})  # integers and operators only
                else:
                    current += 1
                values[name] = current
                if enum in ENUMS:
                    keycodes[name] = current
        except (KeyError, SyntaxError, TypeError):
            if enum in ENUMS:
                raise
    missing = [e for e in ENUMS if not re.search(r"enum\s+%s\s*\{" % e, source)]
    if missing:
        sys.exit(f"enums not found: {missing}")
    return values, keycodes


def parse_numeric_defines():
    """Keycodes that are plain numeric #defines, such as KC_TRANSPARENT."""
    found = {}
    pattern = re.compile(r"^#\s*define\s+(KC_\w+)\s+(0x[0-9A-Fa-f]+|\d+)\s*(?://.*)?$")
    for header in ALIAS_HEADERS:
        for line in open(os.path.join(QMK, header)):
            match = pattern.match(line.strip())
            if match:
                found[match.group(1)] = int(match.group(2), 0)
    return found


def parse_aliases(values):
    aliases = {}
    # The enum member written as RESET in quantum_keycodes.h is renamed to
    # QK_RESET by a macro in the SN32 headers; keep the familiar names usable.
    if "QK_RESET" in values:
        aliases.update({"RESET": "QK_RESET", "QK_BOOT": "QK_RESET"})
    aliases.update(TREES[TREE].get("extra_aliases", {}))
    pattern = re.compile(r"^#\s*define\s+(\w+)\s+(\w+)\s*(?://.*)?$")
    for _ in range(3):  # resolve alias-of-alias chains
        for header in ALIAS_HEADERS:
            for line in open(os.path.join(QMK, header)):
                match = pattern.match(line.strip())
                if not match:
                    continue
                alias, target = match.groups()
                target = aliases.get(target, target)
                if target in values and alias not in values:
                    aliases[alias] = target
    return aliases


def parse_rgb_effects(source, values):
    """Names of the RGB matrix effects compiled into this build, by effect number."""
    match = re.search(r"enum\s+rgb_matrix_effects\s*\{(.*?)\}", source, re.S)
    if not match:
        return []
    names = [e.strip().partition("=")[0].strip() for e in match.group(1).split(",") if e.strip()]
    names = [n for n in names if n != "RGB_MATRIX_EFFECT_MAX"]
    assert [values[n] for n in names] == list(range(len(names))), "effect numbers are not consecutive"
    return [n.removeprefix("RGB_MATRIX_") for n in names]


def main():
    source = preprocess()
    values, keycodes = parse_enums(source)
    keycodes.update(parse_numeric_defines())
    keycodes = {name: value for name, value in keycodes.items() if 0 <= value <= 0xFFFF}
    out = {
        "source": TREES[TREE]["source"],
        "keycodes": dict(sorted(keycodes.items(), key=lambda kv: (kv[1], kv[0]))),
        "aliases": dict(sorted(parse_aliases(keycodes).items())),
        "rgb_effects": parse_rgb_effects(source, values),
    }
    path = os.path.join(ROOT, "tools", f"keycodes-{TREE}.json")
    with open(path, "w") as f:
        json.dump(out, f, indent=1)
        f.write("\n")
    print(f"{len(out['keycodes'])} keycodes, {len(out['aliases'])} aliases, {len(out['rgb_effects'])} RGB effects -> {path}")


if __name__ == "__main__":
    main()
