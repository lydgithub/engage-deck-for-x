#!/usr/bin/env python3
"""Generate simple PNG icons for the extension (no external deps). Python 3.5+."""
from __future__ import print_function

import struct
import zlib
import os

try:
    from pathlib import Path
except ImportError:
    Path = None


def chunk(tag, data):
    return (
        struct.pack(">I", len(data))
        + tag
        + data
        + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
    )


def write_png(path, size, rgb=(29, 155, 240)):
    w = h = size
    r, g, b = rgb
    rows = []
    cx = (w - 1) / 2.0
    cy = (h - 1) / 2.0
    rad = w * 0.34
    m = max(1, size // 10)
    rr = size * 0.22

    for y in range(h):
        row = bytearray([0])
        for x in range(w):
            in_bg = m <= x <= w - 1 - m and m <= y <= h - 1 - m
            if x < m + rr or x > w - 1 - m - rr or y < m + rr or y > h - 1 - m - rr:
                in_bg = False
                corners = [
                    (m + rr, m + rr),
                    (w - 1 - m - rr, m + rr),
                    (m + rr, h - 1 - m - rr),
                    (w - 1 - m - rr, h - 1 - m - rr),
                ]
                for ccx, ccy in corners:
                    if (x - ccx) ** 2 + (y - ccy) ** 2 <= rr * rr:
                        if (x <= m + rr or x >= w - 1 - m - rr) and (
                            y <= m + rr or y >= h - 1 - m - rr
                        ):
                            in_bg = True
                if m + rr <= x <= w - 1 - m - rr and m <= y <= h - 1 - m:
                    in_bg = True
                if m <= x <= w - 1 - m and m + rr <= y <= h - 1 - m - rr:
                    in_bg = True

            head = (x - cx) ** 2 + (y - (cy - rad * 0.35)) ** 2 <= (rad * 0.42) ** 2
            by = y - (cy + rad * 0.15)
            bx = x - cx
            body = (
                (bx * bx) / ((rad * 0.7) ** 2) + (by * by) / ((rad * 0.85) ** 2) <= 1
                and by >= 0
            )

            if head or body:
                row.extend([255, 255, 255, 255])
            elif in_bg:
                row.extend([r, g, b, 255])
            else:
                row.extend([0, 0, 0, 0])
        rows.append(bytes(row) if not isinstance(row, bytes) else row)
        # bytearray -> bytes for join
        if isinstance(row, bytearray):
            rows[-1] = bytes(row)

    raw = b"".join(rows)
    ihdr = struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)
    data = b"".join(
        [
            b"\x89PNG\r\n\x1a\n",
            chunk(b"IHDR", ihdr),
            chunk(b"IDAT", zlib.compress(raw, 9)),
            chunk(b"IEND", b""),
        ]
    )
    with open(path, "wb") as f:
        f.write(data)


def main():
    base = os.path.dirname(os.path.abspath(__file__))
    out = os.path.join(base, "icons")
    if not os.path.isdir(out):
        os.makedirs(out)
    for s in (16, 48, 128):
        path = os.path.join(out, "icon%d.png" % s)
        write_png(path, s)
        print("wrote", path)


if __name__ == "__main__":
    main()
