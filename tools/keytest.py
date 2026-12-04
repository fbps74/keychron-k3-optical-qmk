#!/usr/bin/env python3
"""Interactive key test for the K3 optical ANSI running SonixQMK + VIA.

The keyboard's evdev nodes are grabbed for the duration of the test, so
keystrokes do not reach the console of this (headless) machine. Do not press
Fn+Esc during the test: that is QK_BOOT.

Two modes:

  default   poll the raw switch matrix over VIA raw HID
            (id_get_keyboard_value / id_switch_matrix_state) and record evdev
            key events. Sees all 84 keys including Fn. Ends when all are seen.
  --no-via  record evdev key events only and send nothing to the keyboard
            until the end. Sees 82 keys; Fn and the Light key (RGB_MOD)
            produce no key event. Ends when all are seen.

Both modes finish with a single VIA uptime query as a liveness check.

Usage: keytest.py [--no-via] [--poll-hz HZ] [--timeout S] [--min-seconds S]
                  [--blink-caps]
"""
import argparse
import fcntl
import glob
import os
import select
import struct
import sys
import time

VID_PID = "3434:FE04"
RAW_HID_DESCRIPTOR_PREFIX = bytes.fromhex("0660ff0961")  # usage page 0xFF60, usage 0x61
ROWS, COLS = 6, 16

# Physical key per matrix position, from LAYOUT_75_ansi (optical_ansi.h).
LAYOUT = [
    ["Esc", "F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "F10", "F11", "F12", "PrtSc", "Del", "Light"],
    ["`", "1", "2", "3", "4", "5", "6", "7", "8", "9", "0", "-", "=", "Backspace", None, "PgUp"],
    ["Tab", "Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P", "[", "]", "\\", None, "PgDn"],
    ["Caps", "A", "S", "D", "F", "G", "H", "J", "K", "L", ";", "'", None, "Enter", None, "Home"],
    ["LShift", None, "Z", "X", "C", "V", "B", "N", "M", ",", ".", "/", None, "RShift", "Up", "End"],
    ["LCtrl", "LWin/Opt", "LAlt/Cmd", None, None, None, "Space", None, None, None, "RAlt/Cmd", "Fn", "RCtrl", "Left", "Down", "Right"],
]
KEYS = {(r, c) for r in range(ROWS) for c in range(COLS) if LAYOUT[r][c]}

# Linux key codes per matrix position. A tuple lists the alternatives for
# the Win and Mac base layers; None means no key event (Fn, RGB_MOD).
EVDEV = [
    [1, 59, 60, 61, 62, 63, 64, 65, 66, 67, 68, 87, 88, (99, 4), 111, None],
    [41, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, None, 104],
    [15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 43, None, 109],
    [58, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, None, 28, None, 102],
    [42, None, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, None, 54, 103, 107],
    [29, (125, 56), (56, 125), None, None, None, 57, None, None, None, (100, 126), None, 97, 105, 108, 106],
]

EVIOCGRAB = 0x40044590
EV_KEY, EV_LED, LED_CAPSL = 0x01, 0x11, 0x01
INPUT_EVENT = struct.Struct("llHHi")


def name(pos):
    return LAYOUT[pos[0]][pos[1]]


def find_nodes():
    raw, events = None, []
    for hid in sorted(glob.glob(f"/sys/bus/hid/devices/0003:{VID_PID}.*")):
        with open(hid + "/report_descriptor", "rb") as f:
            if f.read().startswith(RAW_HID_DESCRIPTOR_PREFIX):
                raw = "/dev/" + os.listdir(hid + "/hidraw")[0]
        events += [f"/dev/input/{os.path.basename(p)}" for p in glob.glob(hid + "/input/input*/event*")]
    if not raw or not events:
        sys.exit(f"keyboard {VID_PID} not found (raw={raw}, events={events})")
    return raw, events


def via(fd, *payload, timeout=0.5):
    """Send one VIA command; return the reply or None on timeout."""
    os.write(fd, bytes([0]) + bytes(payload) + bytes(32 - len(payload)))
    ready, _, _ = select.select([fd], [], [], timeout)
    return os.read(fd, 64) if ready else None


def matrix_state(fd):
    reply = via(fd, 0x02, 0x03)
    if reply is None:
        return None
    pressed = set()
    for row in range(ROWS):
        bits = (reply[2 + 2 * row] << 8) | reply[3 + 2 * row]
        pressed |= {(row, col) for col in range(COLS) if bits >> col & 1}
    return pressed


def uptime(fd):
    reply = via(fd, 0x02, 0x01, timeout=2.0)
    return None if reply is None else int.from_bytes(reply[2:6], "big") / 1000


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--no-via", action="store_true", help="evdev only, send nothing while testing")
    ap.add_argument("--poll-hz", type=float, default=50, help="matrix poll rate in VIA mode")
    ap.add_argument("--timeout", type=float, default=240)
    ap.add_argument("--min-seconds", type=float, default=0, help="keep observing at least this long")
    ap.add_argument("--blink-caps", action="store_true", help="blink the caps lock LED three times first")
    args = ap.parse_args()

    raw_path, event_paths = find_nodes()
    raw = os.open(raw_path, os.O_RDWR)
    events = [os.open(p, os.O_RDWR | os.O_NONBLOCK) for p in event_paths]
    for fd in events:
        fcntl.ioctl(fd, EVIOCGRAB, 1)
    print(f"raw HID {raw_path}, evdev {event_paths} (grabbed), mode {'evdev only' if args.no_via else f'VIA matrix at {args.poll_hz:g} Hz'}", flush=True)

    if args.no_via:
        targets = {p for p in KEYS if EVDEV[p[0]][p[1]] is not None}
    else:
        targets = set(KEYS)
        idle = matrix_state(raw)
        if idle is None:
            sys.exit("no VIA reply at start")
        print(f"idle matrix bits (positions without a switch): {sorted(idle - KEYS)}")
        if idle & KEYS:
            print(f"WARNING keys reading as pressed at idle: {sorted(idle & KEYS)}")

    if args.blink_caps:
        for state in (1, 0, 1, 0, 1, 0):
            os.write(events[0], INPUT_EVENT.pack(0, 0, EV_LED, LED_CAPSL, state) + INPUT_EVENT.pack(0, 0, 0, 0, 0))
            time.sleep(0.6)
        print("caps lock LED toggled on/off 3 times", flush=True)

    code_to_pos = {}
    for pos in KEYS:
        codes = EVDEV[pos[0]][pos[1]]
        for code in (codes if isinstance(codes, tuple) else (codes,)):
            if code is not None:
                code_to_pos.setdefault(code, []).append(pos)

    seen = {}          # matrix position -> first time seen
    key_events = []    # (time, evdev code, value)
    via_lost_at = None
    start = time.monotonic()
    last_report = start
    next_poll = start

    def mark(pos, now, source):
        if pos in targets and pos not in seen:
            seen[pos] = now
            print(f"{now:6.1f}s  [{pos[0]},{pos[1]:2}] {name(pos):10} {source:6} ({len(seen)}/{len(targets)})", flush=True)

    print("press every key once now", flush=True)
    while time.monotonic() - start < args.timeout:
        now = time.monotonic() - start
        if len(seen) == len(targets) and now >= args.min_seconds:
            break
        if not args.no_via and via_lost_at is None and time.monotonic() >= next_poll:
            next_poll = time.monotonic() + 1 / args.poll_hz
            state = matrix_state(raw)
            if state is None:
                via_lost_at = now
                print(f"{now:6.1f}s  VIA STOPPED ANSWERING; continuing with evdev only", flush=True)
            else:
                for pos in state & KEYS:
                    mark(pos, now, "matrix")
        for fd in select.select(events, [], [], 0.005)[0]:
            data = os.read(fd, INPUT_EVENT.size * 64)
            for off in range(0, len(data), INPUT_EVENT.size):
                _, _, etype, code, value = INPUT_EVENT.unpack_from(data, off)
                if etype == EV_KEY and value in (0, 1):
                    key_events.append((now, code, value))
                    if value == 1:
                        candidates = [p for p in code_to_pos.get(code, []) if p not in seen] or code_to_pos.get(code, [])
                        if not candidates:
                            print(f"{now:6.1f}s  unexpected key code {code}", flush=True)
                        elif args.no_via or via_lost_at is not None:
                            mark(candidates[0], now, "evdev")
        if time.monotonic() - last_report > 30:
            last_report = time.monotonic()
            missing = sorted(targets - set(seen))
            if missing:
                print(f"{now:6.1f}s  still missing {len(missing)}: {' '.join(name(p) for p in missing)}", flush=True)
            else:
                print(f"{now:6.1f}s  all keys seen, observing until {args.min_seconds:g}s", flush=True)

    elapsed = time.monotonic() - start
    missing = sorted(targets - set(seen))
    down = [code for _, code, value in key_events if value == 1]
    print(f"\n{len(seen)}/{len(targets)} keys seen in {elapsed:.0f} s")
    if missing:
        print("MISSING: " + ", ".join(f"[{r},{c}] {LAYOUT[r][c]}" for r, c in missing))
    print(f"evdev: {len(down)} key-down events, {len(set(down))} distinct codes")
    stuck = {c for _, c, v in key_events if v == 1} - {c for _, c, v in key_events if v == 0}
    if stuck:
        print(f"evdev codes with a press but no release: {sorted(stuck)}")
    if via_lost_at is not None:
        print(f"VIA stopped answering {via_lost_at:.1f} s into the test")
    up = uptime(raw)
    print("liveness: " + ("NO VIA REPLY within 2 s" if up is None else f"VIA answers, firmware uptime {up:.1f} s"))
    time.sleep(0.3)
    for fd in events:
        fcntl.ioctl(fd, EVIOCGRAB, 0)
    sys.exit(1 if missing or up is None else 0)


if __name__ == "__main__":
    main()
