#!/usr/bin/env python3
"""Runtime configuration of the Keychron K3 optical ANSI over VIA raw HID.

Speaks VIA protocol 9 as implemented by the SonixQMK sn32_master firmware:
keymap and macros live in the keyboard's emulated EEPROM and can be read and
changed without reflashing. RGB lighting is not reachable over VIA in that
firmware.

  k3via.py info
  k3via.py dump [--layer N]
  k3via.py get LAYER ROW COL
  k3via.py set LAYER ROW COL KEYCODE
  k3via.py export FILE
  k3via.py apply FILE [--dry-run]
  k3via.py reset-keymap
  k3via.py macro list
  k3via.py macro set N TEXT
  k3via.py macro clear

Keycodes are QMK names from tools/keycodes.json (generated from the pinned
tree), their aliases, 0x1234, or MO(n) TO(n) TG(n) TT(n) OSL(n) DF(n)
LT(layer, kc) MT(mods, kc) LCTL(kc) LSFT(kc) LALT(kc) LGUI(kc) and the R
variants, which nest: LSFT(LGUI(KC_3)).

Macro text: plain ASCII is typed as is; {KC_ENT} taps a key, {+KC_LSFT}
presses and {-KC_LSFT} releases it; {{ and }} are literal braces. This
protocol version has no delays in macros.

Every write is read back and compared. `apply` writes only keys that differ,
because each changed EEPROM byte costs a flash page erase on this MCU.
"""
import argparse
import glob
import json
import os
import re
import select
import sys

VID_PID = "3434:FE04"
RAW_HID_DESCRIPTOR_PREFIX = bytes.fromhex("0660ff0961")  # usage page 0xFF60, usage 0x61
ROWS, COLS = 6, 16
CHUNK = 28  # payload bytes per buffer command
LAYER_NAMES = ["WIN_BASE", "WIN_FN", "MAC_BASE", "MAC_FN"]

# Matrix columns that carry a key, per row (LAYOUT_75_ansi in optical_ansi.h).
KEY_COLS = [
    list(range(16)),
    [c for c in range(16) if c != 14],
    [c for c in range(16) if c != 14],
    [c for c in range(16) if c not in (12, 14)],
    [c for c in range(16) if c not in (1, 12)],
    [0, 1, 2, 6, 10, 11, 12, 13, 14, 15],
]

# VIA command ids (quantum/via.h, protocol 9).
GET_PROTOCOL_VERSION, GET_KEYBOARD_VALUE = 0x01, 0x02
GET_KEYCODE, SET_KEYCODE, KEYMAP_RESET = 0x04, 0x05, 0x06
MACRO_GET_COUNT, MACRO_GET_BUFFER_SIZE, MACRO_GET_BUFFER, MACRO_SET_BUFFER, MACRO_RESET = 0x0C, 0x0D, 0x0E, 0x0F, 0x10
GET_LAYER_COUNT, KEYMAP_GET_BUFFER = 0x11, 0x12
UNHANDLED = 0xFF
SS_TAP, SS_DOWN, SS_UP = 1, 2, 3  # quantum/send_string.h

MOD_FUNCS = {"LCTL": 0x01, "LSFT": 0x02, "LALT": 0x04, "LGUI": 0x08,
             "RCTL": 0x11, "RSFT": 0x12, "RALT": 0x14, "RGUI": 0x18}


class Keycodes:
    def __init__(self):
        path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "keycodes.json")
        with open(path) as f:
            data = json.load(f)
        self.value = dict(data["keycodes"])
        for alias, target in data["aliases"].items():
            self.value[alias] = data["keycodes"][target]
        # Shortest name wins for display; QK_ range markers are not key names.
        self.name = {}
        for name, value in self.value.items():
            if name.startswith("QK_") and name != "QK_RESET" or name == "SAFE_RANGE":
                continue
            best = self.name.get(value)
            if best is None or (len(name), name) < (len(best), best):
                self.name[value] = name
        for name in ("RESET", "KC_LGUI", "KC_RGUI", "KC_RALT"):  # conventional over shortest
            self.name[self.value[name]] = name
        q = data["keycodes"]
        self.layer_funcs = {"MO": q["QK_MOMENTARY"], "DF": q["QK_DEF_LAYER"], "TG": q["QK_TOGGLE_LAYER"],
                            "OSL": q["QK_ONE_SHOT_LAYER"], "TT": q["QK_LAYER_TAP_TOGGLE"], "TO": q["QK_TO"] | 0x10}
        self.qk_lt, self.qk_mt, self.qk_mods = q["QK_LAYER_TAP"], q["QK_MOD_TAP"], q["QK_MODS"]

    def parse(self, text):
        text = text.strip()
        if re.fullmatch(r"0[xX][0-9a-fA-F]{1,4}", text):
            return int(text, 16)
        if text in self.value:
            return self.value[text]
        match = re.fullmatch(r"(\w+)\((.*)\)", text)
        if not match:
            raise ValueError(f"unknown keycode: {text}")
        func, args = match.group(1), self._split(match.group(2))
        if func in self.layer_funcs and len(args) == 1:
            return self.layer_funcs[func] | (int(args[0], 0) & 0xFF if func != "TO" else int(args[0], 0) & 0x0F)
        if func == "LT" and len(args) == 2:
            return self.qk_lt | (int(args[0], 0) & 0xF) << 8 | self._basic(args[1])
        if func == "MT" and len(args) == 2:
            return self.qk_mt | (int(args[0], 0) & 0x1F) << 8 | self._basic(args[1])
        if func in MOD_FUNCS and len(args) == 1:
            inner = self.parse(args[0])
            if inner >= 0x2000:
                raise ValueError(f"{func}() needs a basic or modified keycode: {text}")
            return inner | MOD_FUNCS[func] << 8
        raise ValueError(f"unknown keycode: {text}")

    def _basic(self, text):
        value = self.parse(text)
        if value > 0xFF:
            raise ValueError(f"not a basic keycode: {text}")
        return value

    @staticmethod
    def _split(args):
        parts, depth, current = [], 0, ""
        for ch in args:
            if ch == "," and depth == 0:
                parts.append(current.strip())
                current = ""
                continue
            depth += ch == "("
            depth -= ch == ")"
            current += ch
        return parts + [current.strip()]

    def format(self, value):
        if value in self.name:
            return self.name[value]
        if self.qk_mods <= value < 0x2000 and value >> 8 & 0x0F:
            text = self.format(value & 0xFF)
            mods = value >> 8
            side = "R" if mods & 0x10 else "L"
            for bit, name in ((0x08, "GUI"), (0x04, "ALT"), (0x02, "SFT"), (0x01, "CTL")):
                if mods & bit:
                    text = f"{side}{name}({text})"
            return text
        if self.qk_lt <= value < self.qk_lt + 0x1000:
            return f"LT({value >> 8 & 0xF}, {self.format(value & 0xFF)})"
        if self.qk_mt <= value < self.qk_mt + 0x2000:
            return f"MT(0x{value >> 8 & 0x1F:02X}, {self.format(value & 0xFF)})"
        for func, base in self.layer_funcs.items():
            if value & 0xFF00 == base & 0xFF00 and (func != "TO" or value & 0xF0 == 0x10):
                return f"{func}({value & (0x0F if func == 'TO' else 0xFF)})"
        return f"0x{value:04X}"


class Via:
    def __init__(self):
        nodes = []
        for hid in glob.glob(f"/sys/bus/hid/devices/0003:{VID_PID}.*"):
            with open(hid + "/report_descriptor", "rb") as f:
                if f.read().startswith(RAW_HID_DESCRIPTOR_PREFIX):
                    nodes.append("/dev/" + os.listdir(hid + "/hidraw")[0])
        if len(nodes) != 1:
            sys.exit(f"expected one {VID_PID} raw HID interface, found {nodes}")
        self.fd = os.open(nodes[0], os.O_RDWR)
        while select.select([self.fd], [], [], 0.02)[0]:  # drop stale replies
            os.read(self.fd, 64)

    def command(self, *payload):
        os.write(self.fd, bytes([0]) + bytes(payload) + bytes(32 - len(payload)))
        if not select.select([self.fd], [], [], 1.0)[0]:
            sys.exit(f"no reply to VIA command 0x{payload[0]:02X}")
        reply = os.read(self.fd, 64)
        if reply[0] == UNHANDLED:
            sys.exit(f"firmware does not handle VIA command 0x{payload[0]:02X}")
        if reply[0] != payload[0]:
            sys.exit(f"reply 0x{reply[0]:02X} does not match command 0x{payload[0]:02X}")
        return reply

    def protocol_version(self):
        reply = self.command(GET_PROTOCOL_VERSION)
        return reply[1] << 8 | reply[2]

    def uptime(self):
        return int.from_bytes(self.command(GET_KEYBOARD_VALUE, 0x01)[2:6], "big") / 1000

    def layer_count(self):
        return self.command(GET_LAYER_COUNT)[1]

    def get_keycode(self, layer, row, col):
        reply = self.command(GET_KEYCODE, layer, row, col)
        return reply[4] << 8 | reply[5]

    def set_keycode(self, layer, row, col, value):
        self.command(SET_KEYCODE, layer, row, col, value >> 8, value & 0xFF)
        if self.get_keycode(layer, row, col) != value:
            sys.exit(f"read-back mismatch at layer {layer} [{row},{col}]")

    def read_keymap(self):
        """All layers as [layer][row][col] keycodes."""
        total = self.layer_count() * ROWS * COLS * 2
        data = bytearray()
        while len(data) < total:
            size = min(CHUNK, total - len(data))
            offset = len(data)
            data += self.command(KEYMAP_GET_BUFFER, offset >> 8, offset & 0xFF, size)[4:4 + size]
        words = [data[i] << 8 | data[i + 1] for i in range(0, total, 2)]
        return [[words[(layer * ROWS + row) * COLS:(layer * ROWS + row + 1) * COLS] for row in range(ROWS)]
                for layer in range(total // (ROWS * COLS * 2))]

    def macro_info(self):
        size = self.command(MACRO_GET_BUFFER_SIZE)
        return self.command(MACRO_GET_COUNT)[1], size[1] << 8 | size[2]

    def read_macros(self):
        _, total = self.macro_info()
        data = bytearray()
        while len(data) < total:
            size = min(CHUNK, total - len(data))
            offset = len(data)
            data += self.command(MACRO_GET_BUFFER, offset >> 8, offset & 0xFF, size)[4:4 + size]
        return bytes(data)

    def write_macros(self, data):
        _, total = self.macro_info()
        data = bytes(data).ljust(total, b"\0")
        old = self.read_macros()
        # Same order as the VIA app: mark the buffer as being written (last
        # byte non-zero stops the firmware from playing macros), write, unmark.
        self.command(MACRO_SET_BUFFER, (total - 1) >> 8, (total - 1) & 0xFF, 1, 0xFF)
        for offset in range(0, total - 1, CHUNK):
            chunk = data[offset:min(offset + CHUNK, total - 1)]
            if chunk != old[offset:offset + len(chunk)]:
                self.command(MACRO_SET_BUFFER, offset >> 8, offset & 0xFF, len(chunk), *chunk)
        self.command(MACRO_SET_BUFFER, (total - 1) >> 8, (total - 1) & 0xFF, 1, 0x00)
        if self.read_macros() != data:
            sys.exit("macro buffer read-back mismatch")


def encode_macro(text, kc):
    out = bytearray()
    i = 0
    while i < len(text):
        ch = text[i]
        if text.startswith(("{{", "}}"), i):
            out.append(ord(ch))
            i += 2
        elif ch == "{":
            end = text.index("}", i)
            token = text[i + 1:end]
            code = {"+": SS_DOWN, "-": SS_UP}.get(token[:1], SS_TAP)
            value = kc.parse(token.lstrip("+-"))
            if not 0 < value <= 0xFF:
                raise ValueError(f"macros take basic keycodes only: {token}")
            out += bytes([code, value])
            i = end + 1
        else:
            if not 0x20 <= ord(ch) < 0x7F:
                raise ValueError(f"not printable ASCII: {ch!r}")
            out.append(ord(ch))
            i += 1
    return bytes(out)


def decode_macro(data, kc):
    text, i = "", 0
    while i < len(data):
        byte = data[i]
        if byte in (SS_TAP, SS_DOWN, SS_UP) and i + 1 < len(data):
            text += "{" + {SS_TAP: "", SS_DOWN: "+", SS_UP: "-"}[byte] + kc.format(data[i + 1]) + "}"
            i += 2
        else:
            text += {"{": "{{", "}": "}}"}.get(chr(byte), chr(byte))
            i += 1
    return text


def split_macros(buffer, count):
    macros = buffer.split(b"\0")[:count]
    return macros + [b""] * (count - len(macros))


def keymap_to_names(keymap, kc):
    return [[[kc.format(keymap[layer][row][col]) for col in KEY_COLS[row]] for row in range(ROWS)]
            for layer in range(len(keymap))]


def print_layer(index, rows):
    label = LAYER_NAMES[index] if index < len(LAYER_NAMES) else ""
    print(f"layer {index} {label}")
    for row, names in enumerate(rows):
        print(f"  row {row}: " + "  ".join(names))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("info")
    p = sub.add_parser("dump")
    p.add_argument("--layer", type=int)
    p = sub.add_parser("get")
    p.add_argument("layer", type=int), p.add_argument("row", type=int), p.add_argument("col", type=int)
    p = sub.add_parser("set")
    p.add_argument("layer", type=int), p.add_argument("row", type=int), p.add_argument("col", type=int)
    p.add_argument("keycode")
    sub.add_parser("export").add_argument("file")
    p = sub.add_parser("apply")
    p.add_argument("file"), p.add_argument("--dry-run", action="store_true")
    sub.add_parser("reset-keymap")
    p = sub.add_parser("macro")
    msub = p.add_subparsers(dest="macro_cmd", required=True)
    msub.add_parser("list")
    p = msub.add_parser("set")
    p.add_argument("index", type=int), p.add_argument("text")
    msub.add_parser("clear")
    args = ap.parse_args()

    kc = Keycodes()
    via = Via()
    version = via.protocol_version()
    if version != 0x0009:
        sys.exit(f"VIA protocol 0x{version:04X}; this tool only knows 0x0009")

    if args.cmd == "info":
        count, size = via.macro_info()
        used = sum(map(len, split_macros(via.read_macros(), count))) + count  # text plus terminators
        print(f"VIA protocol 0x{version:04X}, {via.layer_count()} layers, matrix {ROWS}x{COLS}")
        print(f"macros: {count} slots, {used} of {size} bytes used")
        print(f"firmware uptime {via.uptime():.1f} s")
    elif args.cmd == "dump":
        names = keymap_to_names(via.read_keymap(), kc)
        for index, rows in enumerate(names):
            if args.layer in (None, index):
                print_layer(index, rows)
    elif args.cmd == "get":
        value = via.get_keycode(args.layer, args.row, args.col)
        print(f"0x{value:04X} {kc.format(value)}")
    elif args.cmd == "set":
        if args.col not in KEY_COLS[args.row]:
            sys.exit(f"no key at [{args.row},{args.col}]")
        value = kc.parse(args.keycode)
        old = via.get_keycode(args.layer, args.row, args.col)
        via.set_keycode(args.layer, args.row, args.col, value)
        print(f"layer {args.layer} [{args.row},{args.col}]: {kc.format(old)} -> {kc.format(value)} (0x{value:04X}), read back ok")
    elif args.cmd == "export":
        names = keymap_to_names(via.read_keymap(), kc)
        doc = {"keyboard": "keychron/k3/rgb/optical_ansi", "via_protocol": version,
               "layers": {LAYER_NAMES[i] if i < len(LAYER_NAMES) else str(i): rows for i, rows in enumerate(names)}}
        with open(args.file, "w") as f:
            f.write(json.dumps(doc, indent=1).replace('",\n    "', '", "').replace('[\n    "', '["').replace('"\n   ]', '"]'))
            f.write("\n")
        print(f"wrote {args.file}")
    elif args.cmd == "apply":
        with open(args.file) as f:
            wanted = list(json.load(f)["layers"].values())
        current = via.read_keymap()
        if len(wanted) != len(current):
            sys.exit(f"file has {len(wanted)} layers, keyboard has {len(current)}")
        changes = []
        for layer, rows in enumerate(wanted):
            for row in range(ROWS):
                if len(rows[row]) != len(KEY_COLS[row]):
                    sys.exit(f"layer {layer} row {row}: expected {len(KEY_COLS[row])} keys, got {len(rows[row])}")
                for col, text in zip(KEY_COLS[row], rows[row]):
                    value = kc.parse(text)
                    if value != current[layer][row][col]:
                        changes.append((layer, row, col, current[layer][row][col], value))
        for layer, row, col, old, new in changes:
            print(f"layer {layer} [{row},{col:2}]: {kc.format(old)} -> {kc.format(new)}")
            if not args.dry_run:
                via.set_keycode(layer, row, col, new)
        print(f"{len(changes)} key(s) {'would change' if args.dry_run else 'changed and read back'}")
    elif args.cmd == "reset-keymap":
        via.command(KEYMAP_RESET)
        print("keymap reset to the firmware defaults")
    elif args.cmd == "macro":
        count, size = via.macro_info()
        macros = split_macros(via.read_macros(), count)
        if args.macro_cmd == "list":
            for index, data in enumerate(macros):
                if data:
                    print(f"M{index}: {decode_macro(data, kc)}")
            print(f"{sum(map(len, macros)) + count} of {size} bytes used")
        elif args.macro_cmd == "set":
            if not 0 <= args.index < count:
                sys.exit(f"macro index 0..{count - 1}")
            macros[args.index] = encode_macro(args.text, kc)
            buffer = b"\0".join(macros) + b"\0"
            if len(buffer) > size:
                sys.exit(f"macros need {len(buffer)} bytes, buffer is {size}")
            via.write_macros(buffer)
            print(f"M{args.index} = {decode_macro(macros[args.index], kc)} (read back ok); bind it with keycode MACRO{args.index:02d}")
        elif args.macro_cmd == "clear":
            via.command(MACRO_RESET)
            print("all macros cleared")


if __name__ == "__main__":
    main()
