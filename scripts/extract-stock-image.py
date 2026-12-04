#!/usr/bin/env python3
"""Extract the raw SN32F24xB firmware image from a Keychron Windows updater.

The Sonix-based Windows updaters carry the 64 KiB flash image unencrypted in
the PE file. It is located by structure, not by a fixed offset:

  * a Cortex-M0 vector table (initial SP in the 8 KiB SRAM at 0x20000000,
    reset/NMI/HardFault vectors that are Thumb addresses inside 64 KiB flash)
  * the Sonix boot flag 0xAAAA5555 at image offset 0xFFFC

Exactly one location must satisfy both, otherwise the script fails.

Usage: extract-stock-image.py <updater.exe | updater.zip> <out.bin>
The input is only parsed, never executed. Run with `python3 -I`.
"""
import hashlib
import struct
import sys
import zipfile

FLASH_SIZE = 0x10000
RAM_START, RAM_END = 0x20000000, 0x20002000
BOOT_FLAG_OFFSET, BOOT_FLAG = 0xFFFC, 0xAAAA5555


def load(path):
    with open(path, "rb") as f:
        blob = f.read()
    # A PE file is used as is. The updaters embed zip data in their resources,
    # so zipfile.is_zipfile() is also true for the bare .exe.
    if blob[:2] == b"MZ":
        return blob
    with zipfile.ZipFile(path) as z:
        exes = [n for n in z.namelist() if n.lower().endswith(".exe")]
        if len(exes) != 1:
            sys.exit(f"expected exactly one .exe in {path}, found {exes}")
        return z.read(exes[0])


def is_thumb_in_flash(addr):
    return addr & 1 and addr < FLASH_SIZE


def find_images(blob):
    hits = []
    for off in range(0, len(blob) - FLASH_SIZE + 1):
        sp, reset, nmi, hardfault = struct.unpack_from("<4I", blob, off)
        if not (RAM_START < sp <= RAM_END and sp % 4 == 0):
            continue
        if not all(map(is_thumb_in_flash, (reset, nmi, hardfault))):
            continue
        if struct.unpack_from("<I", blob, off + BOOT_FLAG_OFFSET)[0] != BOOT_FLAG:
            continue
        hits.append(off)
    return hits


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    blob = load(sys.argv[1])
    hits = find_images(blob)
    if len(hits) != 1:
        sys.exit(f"expected exactly one image, found {len(hits)} at {[hex(h) for h in hits]}")
    image = blob[hits[0]:hits[0] + FLASH_SIZE]
    with open(sys.argv[2], "wb") as f:
        f.write(image)

    sp, reset = struct.unpack_from("<2I", image, 0)
    # Same algorithm as SonixFlasherC checksum_calculate(): sum of LE u16 words.
    word_sum = sum(struct.unpack(f"<{FLASH_SIZE // 2}H", image)) & 0xFFFF
    print(f"file offset : {hits[0]:#x}")
    print(f"initial SP  : {sp:#010x}")
    print(f"reset vector: {reset:#06x}")
    print(f"sha256      : {hashlib.sha256(image).hexdigest()}")
    print(f"isp checksum: {word_sum:#06x}  (16-bit sum of LE words over 64 KiB)")


if __name__ == "__main__":
    main()
