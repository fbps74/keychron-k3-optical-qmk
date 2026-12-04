#!/usr/bin/env python3
"""Send read-only VIA requests back to back and report when replies stop.

Used to reproduce the raw HID hang seen on the SonixQMK baseline build.
Each request is id_get_keyboard_value / id_uptime; nothing is modified.

Usage: via_stress.py [--count N] [--hz RATE]     (RATE 0 = as fast as possible)
"""
import argparse
import glob
import os
import select
import sys
import time

VID_PID = "3434:FE04"
RAW_HID_DESCRIPTOR_PREFIX = bytes.fromhex("0660ff0961")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--count", type=int, default=30000)
    ap.add_argument("--hz", type=float, default=0)
    args = ap.parse_args()

    nodes = ["/dev/" + os.listdir(h + "/hidraw")[0]
             for h in glob.glob(f"/sys/bus/hid/devices/0003:{VID_PID}.*")
             if open(h + "/report_descriptor", "rb").read().startswith(RAW_HID_DESCRIPTOR_PREFIX)]
    if not nodes:
        sys.exit("raw HID interface not found")
    fd = os.open(nodes[0], os.O_RDWR)
    request = bytes([0, 0x02, 0x01]) + bytes(30)

    start = time.monotonic()
    worst = 0.0
    uptime = None
    for n in range(1, args.count + 1):
        sent = time.monotonic()
        os.write(fd, request)
        if not select.select([fd], [], [], 2.0)[0]:
            print(f"NO REPLY to request {n} after {sent - start:.1f} s (last uptime {uptime})")
            sys.exit(1)
        reply = os.read(fd, 64)
        worst = max(worst, time.monotonic() - sent)
        uptime = int.from_bytes(reply[2:6], "big") / 1000
        if n % 2000 == 0:
            elapsed = time.monotonic() - start
            print(f"{n:6} requests in {elapsed:6.1f} s ({n / elapsed:5.0f}/s), worst latency {worst * 1e3:.1f} ms, uptime {uptime:.1f} s", flush=True)
        if args.hz:
            time.sleep(max(0, 1 / args.hz - (time.monotonic() - sent)))
    print(f"all {args.count} requests answered in {time.monotonic() - start:.1f} s, worst latency {worst * 1e3:.1f} ms")


if __name__ == "__main__":
    main()
