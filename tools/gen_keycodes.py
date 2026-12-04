#!/usr/bin/env python3
"""Generate tools/keycodes.json from the pinned QMK tree.

Keycode numbers differ between QMK versions (this tree predates the 2022
renumbering and speaks VIA protocol 9), so the table is derived from the
headers of the tree the firmware is built from, preprocessed with the flags
of the actual build. Run scripts/build-firmware.sh first.

Output: {"keycodes": {name: value}, "aliases": {alias: canonical name}}
"""
import json
import os
import re
import shlex
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
QMK = os.path.join(ROOT, "third_party", "qmk_sn32_master")
TOOLCHAIN = os.path.join(ROOT, "third_party", "_toolchain", "gcc-arm-none-eabi-10.3-2021.10", "bin")
CFLAGS = os.path.join(QMK, ".build", "obj_keychron_k3_rgb_optical_ansi_via", "cflags.txt")
ENUMS = ("hid_keyboard_keypad_usage", "internal_special_keycodes", "mouse_keys",
         "quantum_keycodes", "via_keycodes", "user_keycodes")
ALIAS_HEADERS = ("quantum/keycode.h", "quantum/quantum_keycodes.h")
STUB = '#include QMK_KEYBOARD_H\n#include "dynamic_keymap.h"\n#include "via.h"\n'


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


def main():
    values, keycodes = parse_enums(preprocess())
    keycodes.update(parse_numeric_defines())
    keycodes = {name: value for name, value in keycodes.items() if 0 <= value <= 0xFFFF}
    out = {
        "source": "SonixQMK sn32_master 917a76c, keychron/k3/rgb/optical_ansi:via",
        "keycodes": dict(sorted(keycodes.items(), key=lambda kv: (kv[1], kv[0]))),
        "aliases": dict(sorted(parse_aliases(keycodes).items())),
    }
    path = os.path.join(ROOT, "tools", "keycodes.json")
    with open(path, "w") as f:
        json.dump(out, f, indent=1)
        f.write("\n")
    print(f"{len(out['keycodes'])} keycodes, {len(out['aliases'])} aliases -> {path}")


if __name__ == "__main__":
    main()
