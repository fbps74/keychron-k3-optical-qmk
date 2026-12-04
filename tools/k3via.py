#!/usr/bin/env python3
"""Runtime configuration of the Keychron K3 optical ANSI over VIA raw HID.

Keymap, macros and (on the newer firmware) RGB settings live in the
keyboard's emulated EEPROM and can be read and changed without reflashing.
Two firmware generations are supported and detected automatically:

  VIA protocol 0x0009   SonixQMK sn32_master (old keycode numbers, macros
                        without delays, no RGB over VIA)
  VIA protocol 0x000D   SonixQMK sn32_develop (current keycode numbers,
                        macro delays, RGB matrix channel)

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
  k3via.py rgb [--brightness 0-255] [--effect N] [--speed 0-255]
               [--hue 0-255] [--sat 0-255] [--save]        (protocol 13 only)
  k3via.py perkey [--profile N] [--color INDEX=RRGGBB ...] [--fill INDEX]
                  [--key ROW,COL=INDEX ...] [--enable | --disable] [--save]
                                                 (custom keymap firmware only)

Keycodes are QMK names from tools/keycodes-<tree>.json (generated from the
pinned trees), 0x1234, or MO(n) TO(n) TG(n) TT(n) OSL(n) DF(n) LT(layer, kc)
MT(mods, kc) LCTL(kc) LSFT(kc) LALT(kc) LGUI(kc) and the R variants, which
nest: LCTL(LGUI(KC_Q)) is Ctrl+Cmd+Q.

Macro text: plain ASCII is typed as is; {KC_ENT} taps a key, {+KC_LSFT}
presses and {-KC_LSFT} releases it, {250} waits 250 ms (protocol 13 only),
{{ and }} are literal braces.

Every write is read back and compared. `apply` writes only keys that differ,
and the macros when the file has them and they differ. The file format is the
same as the backup of the web configurator.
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

# Matrix columns that carry a key, per row (LAYOUT_75_ansi).
KEY_COLS = [
    list(range(16)),
    [c for c in range(16) if c != 14],
    [c for c in range(16) if c != 14],
    [c for c in range(16) if c not in (12, 14)],
    [c for c in range(16) if c not in (1, 12)],
    [0, 1, 2, 6, 10, 11, 12, 13, 14, 15],
]

# VIA command ids (quantum/via.h); the ones used here are the same in both protocols.
GET_PROTOCOL_VERSION, GET_KEYBOARD_VALUE = 0x01, 0x02
GET_KEYCODE, SET_KEYCODE, KEYMAP_RESET = 0x04, 0x05, 0x06
CUSTOM_SET, CUSTOM_GET, CUSTOM_SAVE = 0x07, 0x08, 0x09  # protocol 13
MACRO_GET_COUNT, MACRO_GET_BUFFER_SIZE, MACRO_GET_BUFFER, MACRO_SET_BUFFER, MACRO_RESET = 0x0C, 0x0D, 0x0E, 0x0F, 0x10
GET_LAYER_COUNT, KEYMAP_GET_BUFFER = 0x11, 0x12
UNHANDLED = 0xFF
RGB_MATRIX_CHANNEL = 3
# Per-key colour profiles of the custom keymap: VIA custom channel 0.
PERKEY_CHANNEL, PERKEY_INFO, PERKEY_PALETTE, PERKEY_KEYS, PERKEY_ENABLE, PERKEY_CHUNK = 0, 1, 2, 3, 4, 24
RGB_VALUES = {"brightness": 1, "effect": 2, "speed": 3, "color": 4}
SS_PREFIX, SS_TAP, SS_DOWN, SS_UP, SS_DELAY = 1, 1, 2, 3, 4  # send_string codes

MOD_FUNCS = {"LCTL": 0x01, "LSFT": 0x02, "LALT": 0x04, "LGUI": 0x08,
             "RCTL": 0x11, "RSFT": 0x12, "RALT": 0x14, "RGUI": 0x18}

PROFILES = {
    0x0009: {"tree": "master", "layers": ["WIN_BASE", "WIN_FN", "MAC_BASE", "MAC_FN"],
             "prefer": ("RESET", "KC_LGUI", "KC_RGUI", "KC_RALT")},
    0x000D: {"tree": "develop", "layers": ["MAC_BASE", "MAC_FN", "WIN_BASE", "WIN_FN"],
             "prefer": ("QK_BOOT", "KC_LGUI", "KC_RGUI", "KC_RALT", "KC_LCTL", "KC_RCTL", "KC_LALT",
                        "KC_LSFT", "KC_RSFT", "KC_NO", "KC_TRNS")},
}


class Keycodes:
    def __init__(self, protocol):
        self.new = protocol >= 0x000A
        profile = PROFILES[protocol]
        path = os.path.join(os.path.dirname(os.path.abspath(__file__)), f"keycodes-{profile['tree']}.json")
        with open(path) as f:
            data = json.load(f)
        self.value = dict(data["keycodes"])
        for alias, target in data["aliases"].items():
            self.value[alias] = data["keycodes"][target]
        q = self.value
        # Shortest name wins for display; QK_ range markers are not key names.
        ranges = {n for n in q if n.startswith("QK_") and (n.endswith("_MAX") or n + "_MAX" in q)}
        self.name = {}
        for name, value in q.items():
            if name in ranges or name == "SAFE_RANGE" or name.startswith(("_", "X")):
                continue
            best = self.name.get(value)
            if best is None or (len(name), name) < (len(best), best):
                self.name[value] = name
        for name in profile["prefer"] + ("PK_TOGG", "PK_NEXT"):
            if name in q:
                self.name[q[name]] = name
        self.qk_mods, self.qk_lt, self.qk_mt = q["QK_MODS"], q["QK_LAYER_TAP"], q["QK_MOD_TAP"]
        self.mt_end = self.qk_mt + 0x2000
        self.layer_mask = 0x1F if self.new else 0xFF
        self.layer_funcs = {"MO": q["QK_MOMENTARY"], "DF": q["QK_DEF_LAYER"], "TG": q["QK_TOGGLE_LAYER"],
                            "OSL": q["QK_ONE_SHOT_LAYER"], "TT": q["QK_LAYER_TAP_TOGGLE"],
                            "TO": q["QK_TO"] if self.new else q["QK_TO"] | 0x10}
        self.macro_base = q["QK_MACRO_0"] if self.new else q["MACRO00"]

    def macro_keycode(self, index):
        return self.format(self.macro_base + index)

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
            mask = 0x0F if func == "TO" and not self.new else self.layer_mask
            return self.layer_funcs[func] | int(args[0], 0) & mask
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
        if self.qk_mt <= value < self.mt_end:
            return f"MT(0x{value >> 8 & 0x1F:02X}, {self.format(value & 0xFF)})"
        for func, base in self.layer_funcs.items():
            mask = 0x0F if func == "TO" and not self.new else self.layer_mask
            if value & ~mask == base:
                return f"{func}({value & mask})"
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
        reply = self.command(GET_PROTOCOL_VERSION)
        self.protocol = reply[1] << 8 | reply[2]
        if self.protocol not in PROFILES:
            sys.exit(f"VIA protocol 0x{self.protocol:04X} is not supported by this tool")
        self.layer_names = PROFILES[self.protocol]["layers"]

    def command(self, *payload):
        os.write(self.fd, bytes([0]) + bytes(payload) + bytes(32 - len(payload)))
        # A write that makes the firmware consolidate its emulated EEPROM is
        # answered only after the flash erase (1.8 s measured), hence 5 s.
        if not select.select([self.fd], [], [], 5.0)[0]:
            sys.exit(f"no reply to VIA command 0x{payload[0]:02X}")
        reply = os.read(self.fd, 64)
        if reply[0] == UNHANDLED:
            sys.exit(f"firmware does not handle VIA command 0x{payload[0]:02X}")
        if reply[0] != payload[0]:
            sys.exit(f"reply 0x{reply[0]:02X} does not match command 0x{payload[0]:02X}")
        return reply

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

    def _read_buffer(self, command, total):
        data = bytearray()
        while len(data) < total:
            size = min(CHUNK, total - len(data))
            offset = len(data)
            data += self.command(command, offset >> 8, offset & 0xFF, size)[4:4 + size]
        return bytes(data)

    def read_keymap(self):
        """All layers as [layer][row][col] keycodes."""
        layers = self.layer_count()
        data = self._read_buffer(KEYMAP_GET_BUFFER, layers * ROWS * COLS * 2)
        words = [data[i] << 8 | data[i + 1] for i in range(0, len(data), 2)]
        return [[words[(layer * ROWS + row) * COLS:(layer * ROWS + row + 1) * COLS] for row in range(ROWS)]
                for layer in range(layers)]

    def macro_info(self):
        size = self.command(MACRO_GET_BUFFER_SIZE)
        return self.command(MACRO_GET_COUNT)[1], size[1] << 8 | size[2]

    def read_macros(self):
        return self._read_buffer(MACRO_GET_BUFFER, self.macro_info()[1])

    def write_macros(self, data):
        _, total = self.macro_info()
        data = bytes(data).ljust(total, b"\0")
        old = self.read_macros()
        # Same order as the VIA app: mark the buffer as being written (a
        # non-zero last byte stops the firmware from playing macros), write
        # the changed chunks, unmark.
        self.command(MACRO_SET_BUFFER, (total - 1) >> 8, (total - 1) & 0xFF, 1, 0xFF)
        for offset in range(0, total - 1, CHUNK):
            chunk = data[offset:min(offset + CHUNK, total - 1)]
            if chunk != old[offset:offset + len(chunk)]:
                self.command(MACRO_SET_BUFFER, offset >> 8, offset & 0xFF, len(chunk), *chunk)
        self.command(MACRO_SET_BUFFER, (total - 1) >> 8, (total - 1) & 0xFF, 1, 0x00)
        if self.read_macros() != data:
            sys.exit("macro buffer read-back mismatch")

    def rgb_get(self):
        if self.protocol < 0x000A:
            sys.exit("this firmware has no RGB control over VIA")
        values = {}
        for name, value_id in RGB_VALUES.items():
            reply = self.command(CUSTOM_GET, RGB_MATRIX_CHANNEL, value_id)
            values[name] = (reply[3], reply[4]) if name == "color" else reply[3]
        return values

    def rgb_set(self, name, *data):
        self.command(CUSTOM_SET, RGB_MATRIX_CHANNEL, RGB_VALUES[name], *data)

    def rgb_save(self):
        self.command(CUSTOM_SAVE, RGB_MATRIX_CHANNEL)

    # Per-key colours. LED order is the key order of LAYOUT_75_ansi.
    def perkey_info(self):
        reply = self.command(CUSTOM_GET, PERKEY_CHANNEL, PERKEY_INFO)
        return {"active": reply[3], "profiles": reply[4], "colors": reply[5], "leds": reply[6], "mode": reply[7]}

    def perkey_palette(self, colors):
        return [tuple(self.command(CUSTOM_GET, PERKEY_CHANNEL, PERKEY_PALETTE, i)[4:7]) for i in range(colors)]

    def perkey_keys(self, leds):
        keys = []
        for offset in range(0, leds, PERKEY_CHUNK):
            count = min(PERKEY_CHUNK, leds - offset)
            keys += self.command(CUSTOM_GET, PERKEY_CHANNEL, PERKEY_KEYS, offset, count)[5:5 + count]
        return keys

    def perkey_set_keys(self, offset, values):
        for i in range(0, len(values), PERKEY_CHUNK):
            chunk = values[i:i + PERKEY_CHUNK]
            self.command(CUSTOM_SET, PERKEY_CHANNEL, PERKEY_KEYS, offset + i, len(chunk), *chunk)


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
            i = end + 1
            if token.isdigit():
                if not kc.new:
                    raise ValueError("this firmware has no delays in macros")
                out += bytes([SS_PREFIX, SS_DELAY]) + token.encode() + b"|"
                continue
            code = {"+": SS_DOWN, "-": SS_UP}.get(token[:1], SS_TAP)
            value = kc.parse(token.lstrip("+-"))
            if not 0 < value <= 0xFF:
                raise ValueError(f"macros take basic keycodes only: {token}")
            out += bytes([SS_PREFIX, code, value]) if kc.new else bytes([code, value])
        else:
            if not 0x20 <= ord(ch) < 0x7F:
                raise ValueError(f"not printable ASCII: {ch!r}")
            out.append(ord(ch))
            i += 1
    return bytes(out)


def decode_macro(data, kc):
    marks = {SS_TAP: "", SS_DOWN: "+", SS_UP: "-"}
    text, i = "", 0
    while i < len(data):
        byte = data[i]
        if kc.new and byte == SS_PREFIX and i + 1 < len(data):
            code = data[i + 1]
            if code == SS_DELAY:
                end = data.find(b"|", i)
                end = len(data) if end < 0 else end
                text += "{" + data[i + 2:end].decode("ascii", "replace") + "}"
                i = end + 1
            else:
                text += "{" + marks.get(code, "?") + kc.format(data[i + 2]) + "}"
                i += 3
        elif not kc.new and byte in marks and i + 1 < len(data):
            text += "{" + marks[byte] + kc.format(data[i + 1]) + "}"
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
    p = sub.add_parser("rgb")
    for name in ("brightness", "effect", "speed", "hue", "sat"):
        p.add_argument(f"--{name}", type=int)
    p.add_argument("--save", action="store_true")
    p = sub.add_parser("perkey")
    p.add_argument("--profile", type=int)
    p.add_argument("--color", action="append", default=[], metavar="INDEX=RRGGBB")
    p.add_argument("--fill", type=int, metavar="INDEX")
    p.add_argument("--key", action="append", default=[], metavar="ROW,COL=INDEX")
    p.add_argument("--enable", action="store_true")
    p.add_argument("--disable", action="store_true")
    p.add_argument("--save", action="store_true")
    args = ap.parse_args()

    via = Via()
    kc = Keycodes(via.protocol)
    names = via.layer_names

    if args.cmd == "info":
        count, size = via.macro_info()
        used = sum(map(len, split_macros(via.read_macros(), count))) + count  # text plus terminators
        print(f"VIA protocol 0x{via.protocol:04X} ({PROFILES[via.protocol]['tree']}), "
              f"{via.layer_count()} layers ({', '.join(names)}), matrix {ROWS}x{COLS}")
        print(f"macros: {count} slots, {used} of {size} bytes used")
        print(f"firmware uptime {via.uptime():.1f} s")
    elif args.cmd == "dump":
        for index, rows in enumerate(keymap_to_names(via.read_keymap(), kc)):
            if args.layer in (None, index):
                print(f"layer {index} {names[index] if index < len(names) else ''}")
                for row, keys in enumerate(rows):
                    print(f"  row {row}: " + "  ".join(keys))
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
        layers = keymap_to_names(via.read_keymap(), kc)
        count, _ = via.macro_info()
        doc = {"keyboard": "keychron/k3 optical ansi", "via_protocol": via.protocol,
               "layers": {names[i] if i < len(names) else str(i): rows for i, rows in enumerate(layers)},
               "macros": [decode_macro(m, kc) for m in split_macros(via.read_macros(), count)]}
        with open(args.file, "w") as f:
            f.write(json.dumps(doc, indent=1).replace('",\n    "', '", "').replace('[\n    "', '["').replace('"\n   ]', '"]'))
            f.write("\n")
        print(f"wrote {args.file}")
    elif args.cmd == "apply":
        with open(args.file) as f:
            doc = json.load(f)
        if doc.get("via_protocol", via.protocol) != via.protocol:
            sys.exit(f"file is for VIA protocol {doc['via_protocol']}, keyboard speaks {via.protocol}")
        wanted = list(doc["layers"].values())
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
        if "macros" in doc:
            count, size = via.macro_info()
            wanted_macros = (list(doc["macros"]) + [""] * count)[:count]
            current_macros = [decode_macro(m, kc) for m in split_macros(via.read_macros(), count)]
            if wanted_macros != current_macros:
                buffer = b"\0".join(encode_macro(text, kc) for text in wanted_macros) + b"\0"
                if len(buffer) > size:
                    sys.exit(f"macros need {len(buffer)} bytes, buffer is {size}")
                if not args.dry_run:
                    via.write_macros(buffer)
                print(f"macros {'would change' if args.dry_run else 'changed and read back'}")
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
            print(f"M{args.index} = {decode_macro(macros[args.index], kc)} (read back ok); "
                  f"bind it with keycode {kc.macro_keycode(args.index)}")
        elif args.macro_cmd == "clear":
            via.command(MACRO_RESET)
            print("all macros cleared")
    elif args.cmd == "rgb":
        current = via.rgb_get()
        for name in ("brightness", "effect", "speed"):
            if getattr(args, name) is not None:
                via.rgb_set(name, getattr(args, name) & 0xFF)
        if args.hue is not None or args.sat is not None:
            hue = current["color"][0] if args.hue is None else args.hue
            sat = current["color"][1] if args.sat is None else args.sat
            via.rgb_set("color", hue & 0xFF, sat & 0xFF)
        if args.save:
            via.rgb_save()
        now = via.rgb_get()
        print(f"brightness {now['brightness']}, effect {now['effect']}, speed {now['speed']}, "
              f"hue {now['color'][0]}, sat {now['color'][1]}" + (" (saved)" if args.save else ""))


    elif args.cmd == "perkey":
        led_of = {(row, col): led for led, (row, col) in
                  enumerate((row, col) for row in range(ROWS) for col in KEY_COLS[row])}
        info = via.perkey_info()
        if args.profile is not None:
            via.command(CUSTOM_SET, PERKEY_CHANNEL, PERKEY_INFO, args.profile)
        for item in args.color:
            index, _, rgb = item.partition("=")
            via.command(CUSTOM_SET, PERKEY_CHANNEL, PERKEY_PALETTE, int(index), *bytes.fromhex(rgb))
        if args.fill is not None:
            via.perkey_set_keys(0, [args.fill] * info["leds"])
        for item in args.key:
            position, _, index = item.partition("=")
            row, col = (int(v) for v in position.split(","))
            via.perkey_set_keys(led_of[(row, col)], [int(index)])
        if args.enable or args.disable:
            via.command(CUSTOM_SET, PERKEY_CHANNEL, PERKEY_ENABLE, 1 if args.enable else 0)
        if args.save:
            via.command(CUSTOM_SAVE, PERKEY_CHANNEL)
        info = via.perkey_info()
        palette = via.perkey_palette(info["colors"])
        keys = via.perkey_keys(info["leds"])
        enabled = via.command(CUSTOM_GET, PERKEY_CHANNEL, PERKEY_ENABLE)[3]
        print(f"profile {info['active']} of {info['profiles']}, per-key effect {'on' if enabled else 'off'}"
              + (" (saved)" if args.save else ""))
        print("palette: " + " ".join(f"{i}={r:02x}{g:02x}{b:02x}" for i, (r, g, b) in enumerate(palette)))
        positions = list(led_of)
        used = sorted(set(keys))
        for index in used:
            leds = [positions[led] for led, value in enumerate(keys) if value == index]
            shown = "all other keys" if len(leds) > 40 else " ".join(f"[{r},{c}]" for r, c in leds)
            print(f"  colour {index}: {len(leds)} keys: {shown}")


if __name__ == "__main__":
    main()
