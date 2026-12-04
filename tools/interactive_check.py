#!/usr/bin/env python3
"""User-paced check of caps LED, Mac/Win switch and bootloader entry.

Grabs the keyboard's evdev nodes (keystrokes stay off the console) and logs
every key press with a timestamp until the keyboard disconnects or the
timeout expires. Sends nothing over raw HID.

  * Caps Lock: the script plays the host's part and sets the caps LED to
    follow each Caps Lock press (the grab keeps the kernel from doing it).
  * Win/Option key, matrix [5,1]: KEY_LEFTMETA on the Win layer,
    KEY_LEFTALT on the Mac layer. Shows what the side switch selects.
  * Fn+Esc (QK_BOOT): the keyboard drops off the bus, which ends the script.

With --switch-presses N the script also ends after N presses of the
Win/Option or Alt/Cmd key and prints the sequence.

Usage: interactive_check.py [--timeout SECONDS] [--switch-presses N]
"""
import argparse
import fcntl
import glob
import os
import select
import struct
import time

VID_PID = "3434:FE04"
EVIOCGRAB = 0x40044590
EV_KEY, EV_LED, LED_CAPSL = 0x01, 0x11, 0x01
KEY_CAPSLOCK, KEY_LEFTALT, KEY_LEFTMETA = 58, 56, 125
INPUT_EVENT = struct.Struct("llHHi")
NOTES = {
    KEY_CAPSLOCK: "Caps Lock",
    KEY_LEFTALT: "KEY_LEFTALT  -> [5,1] on Mac layer / [5,2] on Win layer",
    KEY_LEFTMETA: "KEY_LEFTMETA -> [5,1] on Win layer / [5,2] on Mac layer",
}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--timeout", type=float, default=1500)
    ap.add_argument("--switch-presses", type=int, default=0)
    args = ap.parse_args()

    paths = [f"/dev/input/{os.path.basename(p)}"
             for hid in sorted(glob.glob(f"/sys/bus/hid/devices/0003:{VID_PID}.*"))
             for p in glob.glob(hid + "/input/input*/event*")]
    fds = [os.open(p, os.O_RDWR | os.O_NONBLOCK) for p in paths]
    for fd in fds:
        fcntl.ioctl(fd, EVIOCGRAB, 1)
    print(f"grabbed {paths}", flush=True)

    caps = 0
    switch_codes = []
    start = time.monotonic()
    while time.monotonic() - start < args.timeout:
        for fd in select.select(fds, [], [], 0.5)[0]:
            try:
                data = os.read(fd, INPUT_EVENT.size * 64)
            except OSError as err:
                print(f"{time.monotonic() - start:7.1f}s keyboard gone ({err.strerror})", flush=True)
                return
            for off in range(0, len(data), INPUT_EVENT.size):
                _, _, etype, code, value = INPUT_EVENT.unpack_from(data, off)
                if etype != EV_KEY or value != 1:
                    continue
                print(f"{time.monotonic() - start:7.1f}s key {code:3} {NOTES.get(code, '')}", flush=True)
                if code == KEY_CAPSLOCK:
                    caps ^= 1
                    os.write(fds[0], INPUT_EVENT.pack(0, 0, EV_LED, LED_CAPSL, caps) + INPUT_EVENT.pack(0, 0, 0, 0, 0))
                    print(f"         caps LED set {'ON' if caps else 'OFF'}", flush=True)
                if code in (KEY_LEFTALT, KEY_LEFTMETA):
                    switch_codes.append(code)
                    if args.switch_presses and len(switch_codes) >= args.switch_presses:
                        print(f"switch sequence: {switch_codes}", flush=True)
                        time.sleep(0.3)
                        return
    print("timeout", flush=True)


if __name__ == "__main__":
    main()
