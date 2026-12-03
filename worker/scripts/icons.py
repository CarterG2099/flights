"""Draws the app icons (a white plane on navy) and the notification badge (the
same plane, white on see-through, since Android draws a badge from its
transparency alone) as PNGs with only the standard library.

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


def coverage(size, margin):
    """How much of each pixel the plane covers, 0 to 1, row by row."""
    poly = [(margin + x * (1 - 2 * margin), margin + y * (1 - 2 * margin)) for x, y in rotate(PLANE)]
    return [[sum(inside((px + dx) / size, (py + dy) / size, poly) for dx in (0.25, 0.75) for dy in (0.25, 0.75)) / 4
             for px in range(size)] for py in range(size)]


def draw(size):
    rows = []
    for line in coverage(size, 0.14):  # keep inside the maskable safe zone
        row = bytearray([0])
        for a in line:
            row += bytes(round(NAVY[k] * (1 - a) + WHITE[k] * a) for k in range(3))
        rows.append(bytes(row))
    return png(size, b"".join(rows))


def badge(size):
    rows = []
    for line in coverage(size, 0.02):  # a badge is tiny, so the plane fills it
        row = bytearray([0])
        for a in line:
            row += bytes(WHITE) + bytes([round(255 * a)])
        rows.append(bytes(row))
    return png(size, b"".join(rows), alpha=True)


def png(size, raw, alpha=False):
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6 if alpha else 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


if __name__ == "__main__":
    out = sys.argv[1]
    for size in (180, 192, 512):
        with open(f"{out}/icon-{size}.png", "wb") as f:
            f.write(draw(size))
    with open(f"{out}/badge-96.png", "wb") as f:
        f.write(badge(96))
