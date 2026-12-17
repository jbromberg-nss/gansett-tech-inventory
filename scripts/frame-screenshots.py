#!/usr/bin/env python3
"""Put a gold border around the README screenshots so they stand out from GitHub's page.

GitHub strips inline styles from a README, so the border is drawn into the PNG itself.
Standard library only (no Pillow on the maintainer's computer). A framed file carries a
tEXt chunk `gti-framed`, so running this twice leaves it alone.

    python3 scripts/frame-screenshots.py                 # every PNG in docs/screenshots/
    python3 scripts/frame-screenshots.py a.png b.png     # just these
"""
import struct
import sys
import zlib
from pathlib import Path

BORDER = 6                     # px of gold on each side
GOLD = (0xD4, 0xA7, 0x2C)      # gold-ish, readable on GitHub light and dark
EDGE = (0x9A, 0x74, 0x12)      # 1 px darker line on the outside so it reads on white
MARK = b"gti-framed"
SIG = b"\x89PNG\r\n\x1a\n"


def chunks(data):
    """Yield (type, body) for every chunk after the signature."""
    i = 8
    while i < len(data):
        n = struct.unpack(">I", data[i:i + 4])[0]
        yield data[i + 4:i + 8], data[i + 8:i + 8 + n]
        i += 12 + n


def unfilter(raw, width, height, bpp):
    """Undo PNG row filters; return a list of bytearray rows."""
    stride = width * bpp
    rows, prev, i = [], bytearray(stride), 0
    for _ in range(height):
        ft = raw[i]
        row = bytearray(raw[i + 1:i + 1 + stride])
        i += 1 + stride
        for x in range(stride):
            a = row[x - bpp] if x >= bpp else 0
            b = prev[x]
            c = prev[x - bpp] if x >= bpp else 0
            if ft == 1:
                row[x] = (row[x] + a) & 255
            elif ft == 2:
                row[x] = (row[x] + b) & 255
            elif ft == 3:
                row[x] = (row[x] + ((a + b) >> 1)) & 255
            elif ft == 4:
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                row[x] = (row[x] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
        rows.append(row)
        prev = row
    return rows


def chunk(kind, body):
    return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body) & 0xFFFFFFFF)


def frame(path):
    data = path.read_bytes()
    if data[:8] != SIG:
        return "not a PNG"
    ihdr, idat, keep = None, b"", []
    for kind, body in chunks(data):
        if kind == b"IHDR":
            ihdr = body
        elif kind == b"IDAT":
            idat += body
        elif kind == b"tEXt" and body.startswith(MARK):
            return "already framed"
        elif kind in (b"sRGB", b"gAMA", b"pHYs"):
            keep.append((kind, body))
    w, h, depth, ctype, _, _, interlace = struct.unpack(">IIBBBBB", ihdr)
    if depth != 8 or ctype not in (2, 6) or interlace:
        return f"skipped (depth {depth}, colour type {ctype}, interlace {interlace})"
    bpp = 3 if ctype == 2 else 4
    rows = unfilter(zlib.decompress(idat), w, h, bpp)

    W, H = w + 2 * BORDER, h + 2 * BORDER
    alpha = b"\xff" if bpp == 4 else b""
    gold, edge = bytes(GOLD) + alpha, bytes(EDGE) + alpha

    def solid_row(y):
        if y == 0 or y == H - 1:
            return edge * W
        return edge + gold * (W - 2) + edge

    side_l = edge + gold * (BORDER - 1)
    side_r = gold * (BORDER - 1) + edge
    out = bytearray()
    for y in range(H):
        out += b"\x00"
        if BORDER <= y < H - BORDER:
            out += side_l + rows[y - BORDER] + side_r
        else:
            out += solid_row(y)
    png = SIG + chunk(b"IHDR", struct.pack(">IIBBBBB", W, H, 8, ctype, 0, 0, 0))
    for kind, body in keep:
        png += chunk(kind, body)
    png += chunk(b"tEXt", MARK + b"\x00yes")
    png += chunk(b"IDAT", zlib.compress(bytes(out), 9)) + chunk(b"IEND", b"")
    path.write_bytes(png)
    return f"framed {w}x{h} -> {W}x{H}"


def main():
    root = Path(__file__).resolve().parent.parent
    files = [Path(a) for a in sys.argv[1:]] or sorted((root / "docs" / "screenshots").glob("*.png"))
    for f in files:
        print(f"{f.name}: {frame(f)}")


if __name__ == "__main__":
    main()
