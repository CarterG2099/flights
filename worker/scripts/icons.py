"""Draws the app icons (a white plane on navy) as PNGs with only the standard library.

    python3 scripts/icons.py public
"""

import struct
import sys
import zlib

NAVY = (29, 53, 87)
WHITE = (255, 255, 255)

# Top-down plane pointing up-right, in a 0..1 square.
PLANE = [
    (0.50, 0.08), (0.56, 0.20), (0.56, 0.40), (0.90, 0.58), (0.90, 0.66), (0.56, 0.56),
    (0.56, 0.78), (0.66, 0.86), (0.66, 0.92), (0.50, 0.87), (0.34, 0.92), (0.34, 0.86),
    (0.44, 0.78), (0.44, 0.56), (0.10, 0.66), (0.10, 0.58), (0.44, 0.40), (0.44, 0.20),
]


def inside(x, y, poly):
    hit = False
    j = len(poly) - 1
    for i, (xi, yi) in enumerate(poly):
        xj, yj = poly[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            hit = not hit
        j = i
    return hit


def rotate(poly, cx=0.5, cy=0.5):
    # 45 degrees clockwise, so the nose points to the top right.
    import math
    c, s = math.cos(math.radians(45)), math.sin(math.radians(45))
    return [(cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c) for x, y in poly]


def draw(size):
    poly = [(0.14 + x * 0.72, 0.14 + y * 0.72) for x, y in rotate(PLANE)]  # keep inside the maskable safe zone
    rows = []
    for py in range(size):
        row = bytearray([0])
        for px in range(size):
            hits = sum(inside((px + dx) / size, (py + dy) / size, poly) for dx in (0.25, 0.75) for dy in (0.25, 0.75))
            a = hits / 4
            row += bytes(round(NAVY[k] * (1 - a) + WHITE[k] * a) for k in range(3))
        rows.append(bytes(row))
    return png(size, b"".join(rows))


def png(size, raw):
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


if __name__ == "__main__":
    out = sys.argv[1]
    for size in (180, 192, 512):
        with open(f"{out}/icon-{size}.png", "wb") as f:
            f.write(draw(size))
