#!/usr/bin/env python3
"""Interactive key test for the K3 optical ANSI running SonixQMK + VIA.

Two independent observations are recorded while keys are pressed:

  * the raw switch matrix, polled over VIA raw HID
    (id_get_keyboard_value / id_switch_matrix_state), which also sees Fn
  * the key events the kernel receives on the keyboard's evdev nodes

The evdev nodes are grabbed for the duration of the test, so keystrokes do
not reach the console of this (headless) machine.

The test ends when every one of the 84 keys has been seen in the matrix, or
after --timeout seconds. Do not press Fn+Esc during the test: that is
QK_BOOT.

Usage: keytest.py [--timeout SECONDS] [--blink-caps]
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

EVIOCGRAB = 0x40044590
EV_KEY, EV_LED, LED_CAPSL = 0x01, 0x11, 0x01
INPUT_EVENT = struct.Struct("llHHi")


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


def via(fd, *payload):
    os.write(fd, bytes([0]) + bytes(payload) + bytes(32 - len(payload)))
    ready, _, _ = select.select([fd], [], [], 0.5)
    if not ready:
        raise TimeoutError("no VIA reply")
    return os.read(fd, 64)


def matrix_state(fd):
    reply = via(fd, 0x02, 0x03)
    pressed = set()
    for row in range(ROWS):
        bits = (reply[2 + 2 * row] << 8) | reply[3 + 2 * row]
        pressed |= {(row, col) for col in range(COLS) if bits >> col & 1}
    return pressed


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--timeout", type=float, default=180)
    ap.add_argument("--blink-caps", action="store_true", help="blink the caps lock LED three times first")
    args = ap.parse_args()

    raw_path, event_paths = find_nodes()
    raw = os.open(raw_path, os.O_RDWR)
    events = [os.open(p, os.O_RDWR | os.O_NONBLOCK) for p in event_paths]
    for fd in events:
        fcntl.ioctl(fd, EVIOCGRAB, 1)
    print(f"raw HID {raw_path}, evdev {event_paths} (grabbed)", flush=True)

    idle = matrix_state(raw)
    print(f"idle matrix bits (positions without a switch): {sorted(idle - KEYS)}")
    if idle & KEYS:
        print(f"WARNING keys reading as pressed at idle: {sorted(idle & KEYS)}")

    if args.blink_caps:
        for state in (1, 0, 1, 0, 1, 0):
            os.write(events[0], INPUT_EVENT.pack(0, 0, EV_LED, LED_CAPSL, state) + INPUT_EVENT.pack(0, 0, 0, 0, 0))
            time.sleep(0.5)
        print("caps lock LED blinked 3 times", flush=True)

    seen = {}          # matrix position -> first time seen
    key_events = []    # (time, evdev code, value)
    start = time.monotonic()
    last_report = start
    while len(seen) < len(KEYS) and time.monotonic() - start < args.timeout:
        now = time.monotonic() - start
        for pos in matrix_state(raw) & KEYS:
            if pos not in seen:
                seen[pos] = now
                print(f"{now:6.1f}s  [{pos[0]},{pos[1]:2}] {LAYOUT[pos[0]][pos[1]]:10} ({len(seen)}/{len(KEYS)})", flush=True)
        for fd in select.select(events, [], [], 0.003)[0]:
            data = os.read(fd, INPUT_EVENT.size * 64)
            for off in range(0, len(data), INPUT_EVENT.size):
                _, _, etype, code, value = INPUT_EVENT.unpack_from(data, off)
                if etype == EV_KEY and value in (0, 1):
                    key_events.append((now, code, value))
        if time.monotonic() - last_report > 30:
            last_report = time.monotonic()
            missing = sorted(KEYS - set(seen))
            print(f"        still missing {len(missing)}: {' '.join(LAYOUT[r][c] for r, c in missing)}", flush=True)

    missing = sorted(KEYS - set(seen))
    down = [code for _, code, value in key_events if value == 1]
    print(f"\nmatrix: {len(seen)}/{len(KEYS)} keys seen")
    if missing:
        print("MISSING: " + ", ".join(f"[{r},{c}] {LAYOUT[r][c]}" for r, c in missing))
    print(f"evdev: {len(down)} key-down events, {len(set(down))} distinct codes: {sorted(set(down))}")
    stuck = {c for _, c, v in key_events if v == 1} - {c for _, c, v in key_events if v == 0}
    if stuck:
        print(f"evdev codes with a press but no release: {sorted(stuck)}")
    time.sleep(0.3)
    for fd in events:
        fcntl.ioctl(fd, EVIOCGRAB, 0)
    sys.exit(1 if missing else 0)


if __name__ == "__main__":
    main()
