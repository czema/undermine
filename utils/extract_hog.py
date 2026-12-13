#!/usr/bin/env python3
"""
Extract files from a Descent 1 HOG archive (descent.hog).

Usage:
    python extract_hog.py [descent.hog] [-e EXT ...] [-o OUTDIR] [--list] [--all]

By default extracts the level files (*.rdl). Use -e to choose other
extensions (e.g. -e rdl sdl), --all for every file, or --list to just
print the archive contents.

HOG layout:
    "DHF"                         3-byte signature
    repeated until end of file:
        char  name[13]            NUL-padded file name
        int32 length              little-endian
        byte  data[length]
"""

import argparse
import os
import struct
import sys


def read_hog(path):
    """Yield (name, data) for every file in the HOG."""
    with open(path, "rb") as f:
        if f.read(3) != b"DHF":
            sys.exit(f"{path} is not a Descent HOG file (missing DHF signature)")
        while True:
            hdr = f.read(17)
            if len(hdr) == 0:
                return
            if len(hdr) < 17:
                sys.exit("Truncated HOG entry header")
            name = hdr[:13].split(b"\0", 1)[0].decode("ascii", "replace")
            (length,) = struct.unpack("<i", hdr[13:17])
            data = f.read(length)
            if len(data) != length:
                sys.exit(f"Truncated data for {name}")
            yield name, data


def safe_filename(name):
    # HOG names are DOS 8.3 names; strip anything that could escape the output folder.
    name = os.path.basename(name.replace("\\", "/"))
    return "".join(ch if ch.isalnum() or ch in "-_." else "_" for ch in name) or "unnamed"


def main():
    ap = argparse.ArgumentParser(description="Extract files from a Descent 1 HOG archive.")
    ap.add_argument("hog", nargs="?", default="DESCENT.HOG", help="path to descent.hog")
    ap.add_argument("-e", "--ext", nargs="+", default=["rdl"],
                    help="extensions to extract (default: rdl)")
    ap.add_argument("--all", action="store_true", help="extract every file")
    ap.add_argument("-o", "--outdir", default="hog_files", help="output folder")
    ap.add_argument("--list", action="store_true", help="list contents and exit")
    args = ap.parse_args()

    exts = {"." + e.lower().lstrip(".") for e in args.ext}

    if args.list:
        for name, data in read_hog(args.hog):
            print(f"{len(data):>10}  {name}")
        return

    os.makedirs(args.outdir, exist_ok=True)
    count = 0
    for name, data in read_hog(args.hog):
        if not args.all and os.path.splitext(name)[1].lower() not in exts:
            continue
        with open(os.path.join(args.outdir, safe_filename(name)), "wb") as f:
            f.write(data)
        count += 1
    print(f"Extracted {count} files to {os.path.abspath(args.outdir)}")


if __name__ == "__main__":
    main()
