#!/usr/bin/env python3
"""
Export the screens and soundtrack from a Descent 1 HOG file (descent.hog).

Usage:
    python extract_hog_media.py [descent.hog] [-o OUTDIR]

Writes into OUTDIR (default: hog_data):
    screens/      every .pcx image as an indexed PNG (lossless, own palette)
    music/        every .hmp song as a standard MIDI file (.mid); the level
                  songs gameNN.hmp are written as levelNN.mid
    levels.json   which music and briefing screens go with each level, plus
                  the screens and songs used outside levels

The level/screen/music relationships are not stored in the data files:
    - Music comes from descent.sng (in the HOG) plus the rule the game uses
      to pick a level song (songs_play_level_song in d1x-rebirth songs.c).
    - Briefing screens come from the Briefing_screens table compiled into the
      game (d1x-rebirth titles.c), reproduced in BRIEFING_SCREENS below.

.hmq files (alternate versions of some songs) are not exported: neither
descent.sng nor d1x-rebirth refers to them.
"""

import argparse
import json
import os
import re
import struct
import sys
import zlib


# --------------------------------------------------------------------------- #
# HOG
# --------------------------------------------------------------------------- #

def read_hog(path):
    """Return {lowercase name: bytes} for every file in a Descent 1 HOG."""
    files = {}
    with open(path, "rb") as f:
        if f.read(3) != b"DHF":
            sys.exit(f"{path} is not a Descent HOG file (missing DHF signature)")
        while True:
            hdr = f.read(17)
            if len(hdr) < 17:
                return files
            name = hdr[:13].split(b"\0", 1)[0].decode("ascii", "replace").lower()
            (length,) = struct.unpack("<i", hdr[13:17])
            files[name] = f.read(length)


# --------------------------------------------------------------------------- #
# PCX -> indexed PNG
# --------------------------------------------------------------------------- #

def decode_pcx(data):
    """Decode an 8-bit, single-plane, RLE PCX. Returns (w, h, pixels, palette_rgb)."""
    if data[0] != 0x0A or data[2] != 1:
        raise ValueError("not an RLE-encoded PCX")
    bpp, nplanes = data[3], data[65]
    if bpp != 8 or nplanes != 1:
        raise ValueError(f"unsupported PCX: {bpp} bpp, {nplanes} planes")
    xmin, ymin, xmax, ymax = struct.unpack_from("<4H", data, 4)
    (bpl,) = struct.unpack_from("<H", data, 66)
    w, h = xmax - xmin + 1, ymax - ymin + 1

    if len(data) < 769 or data[-769] != 0x0C:
        raise ValueError("PCX has no 256-colour palette")
    palette = data[-768:]

    # RLE stream: a byte >= 0xC0 is a run count (low 6 bits) for the next byte.
    need = bpl * h
    out = bytearray()
    i, end = 128, len(data) - 769
    while len(out) < need and i < end:
        b = data[i]
        i += 1
        if b >= 0xC0:
            out += bytes([data[i]]) * (b & 0x3F)
            i += 1
        else:
            out.append(b)
    if len(out) < need:
        raise ValueError("PCX image data is truncated")
    pixels = b"".join(bytes(out[y * bpl:y * bpl + w]) for y in range(h))
    return w, h, pixels, palette


def write_indexed_png(path, w, h, pixels, palette):
    def chunk(tag, body):
        c = struct.pack(">I", len(body)) + tag + body
        return c + struct.pack(">I", zlib.crc32(tag + body) & 0xFFFFFFFF)

    raw = b"".join(b"\0" + pixels[y * w:(y + 1) * w] for y in range(h))
    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n"
                + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 3, 0, 0, 0))
                + chunk(b"PLTE", bytes(palette))
                + chunk(b"IDAT", zlib.compress(raw, 9))
                + chunk(b"IEND", b""))


# --------------------------------------------------------------------------- #
# HMP -> MIDI  (port of hmp2mid / hmptrk2mid from d1x-rebirth misc/hmp.c)
# --------------------------------------------------------------------------- #

HMP_TRACK_TABLE = 0x308
MIDI_DIVISION = 0xC0          # 192 ticks per quarter note
# Tempo track: 0x188000 us per quarter -> 192 ticks = ~120 ticks/second,
# matching HMP's 120 Hz timebase.
TEMPO_TRACK = (b"MTrk" + struct.pack(">I", 11)
               + bytes([0, 0xFF, 0x51, 0x03, 0x18, 0x80, 0x00, 0, 0xFF, 0x2F, 0]))
HMP_LOOP_START, HMP_LOOP_END = 110, 111   # controller numbers used as loop markers


def midi_varlen(value):
    out = [value & 0x7F]
    value >>= 7
    while value:
        out.append((value & 0x7F) | 0x80)
        value >>= 7
    return bytes(reversed(out))


def hmp_track_to_midi(data):
    """Convert one HMP track's event data to MIDI track data. Returns (bytes, loop_markers)."""
    out = bytearray()
    loops = set()
    i, n = 0, len(data)
    while i < n:
        # HMP delta time: little-endian 7-bit groups, high bit set on the LAST byte
        delta, shift = 0, 0
        while True:
            b = data[i]
            i += 1
            delta |= (b & 0x7F) << shift
            shift += 7
            if b & 0x80:
                break
            if shift > 28:
                raise ValueError("bad delta time")
        out += midi_varlen(delta)

        status = data[i]
        if status == 0xFF:                       # meta event
            length = data[i + 2]
            out += data[i:i + 3 + length]
            if data[i + 1] == 0x2F:              # end of track
                return bytes(out), loops
            i += 3 + length
        elif status & 0xF0 in (0x80, 0x90, 0xA0, 0xB0, 0xE0):
            if status & 0xF0 == 0xB0 and data[i + 1] in (HMP_LOOP_START, HMP_LOOP_END):
                loops.add(data[i + 1])
            out += data[i:i + 3]
            i += 3
        elif status & 0xF0 in (0xC0, 0xD0):
            out += data[i:i + 2]
            i += 2
        else:
            raise ValueError(f"unsupported HMP event {status:#x}")
    out += b"\0\xFF\x2F\0"                        # track had no end marker
    return bytes(out), loops


def hmp_to_midi(data):
    """Convert an HMP file to a format-1 MIDI file. Returns (bytes, has_loop_points)."""
    if data[:8] != b"HMIMIDIP":
        raise ValueError("not an HMP file")
    (num_tracks,) = struct.unpack_from("<i", data, 0x30)
    if not 1 <= num_tracks <= 32:
        raise ValueError(f"implausible track count {num_tracks}")

    tracks = []
    p = HMP_TRACK_TABLE
    for _ in range(num_tracks):
        (length,) = struct.unpack_from("<i", data, p + 4)   # includes 12-byte track header
        tracks.append(data[p + 12:p + length])
        p += length

    # Track 0 of an HMP holds no notes; like d1x, replace it with a tempo track.
    out = bytearray(b"MThd" + struct.pack(">IHHH", 6, 1, num_tracks, MIDI_DIVISION))
    out += TEMPO_TRACK
    loops = set()
    for trk in tracks[1:]:
        body, trk_loops = hmp_track_to_midi(trk)
        loops |= trk_loops
        out += b"MTrk" + struct.pack(">I", len(body)) + body
    return bytes(out), HMP_LOOP_START in loops


# --------------------------------------------------------------------------- #
# Level / screen / music relationships
# --------------------------------------------------------------------------- #

# From d1x-rebirth titles.c (Briefing_screens), registered Descent 1:
# (pcx, level, briefing.txb message number, text box x, y, width, height)
# Level 0 is the new-game intro, shown before level 1's own screens.
# Levels -1..-3 are the secret levels. 0x7E is the registered ending (endreg.txb).
ENDING_REGISTERED = 0x7E
BRIEFING_SCREENS = [
    ("brief01", 0, 1, 13, 140, 290, 59), ("brief02", 0, 2, 27, 34, 257, 177),
    ("brief03", 0, 3, 20, 22, 257, 177), ("brief02", 0, 4, 27, 34, 257, 177),
    ("moon01", 1, 5, 10, 10, 300, 170), ("moon01", 2, 6, 10, 10, 300, 170),
    ("moon01", 3, 7, 10, 10, 300, 170),
    ("venus01", 4, 8, 15, 15, 300, 200), ("venus01", 5, 9, 15, 15, 300, 200),
    ("brief03", 6, 10, 20, 22, 257, 177),
    ("merc01", 6, 11, 10, 15, 300, 200), ("merc01", 7, 12, 10, 15, 300, 200),
    ("brief03", 8, 13, 20, 22, 257, 177),
    ("mars01", 8, 14, 10, 100, 300, 200), ("mars01", 9, 15, 10, 100, 300, 200),
    ("brief03", 10, 16, 20, 22, 257, 177), ("mars01", 10, 17, 10, 100, 300, 200),
    ("jup01", 11, 18, 10, 40, 300, 200), ("jup01", 12, 19, 10, 40, 300, 200),
    ("brief03", 13, 20, 20, 22, 257, 177),
    ("jup01", 13, 21, 10, 40, 300, 200), ("jup01", 14, 22, 10, 40, 300, 200),
    ("saturn01", 15, 23, 10, 40, 300, 200), ("brief03", 16, 24, 20, 22, 257, 177),
    ("saturn01", 16, 25, 10, 40, 300, 200), ("brief03", 17, 26, 20, 22, 257, 177),
    ("saturn01", 17, 27, 10, 40, 300, 200),
    ("uranus01", 18, 28, 100, 100, 300, 200), ("uranus01", 19, 29, 100, 100, 300, 200),
    ("uranus01", 20, 30, 100, 100, 300, 200), ("uranus01", 21, 31, 100, 100, 300, 200),
    ("neptun01", 22, 32, 10, 20, 300, 200), ("neptun01", 23, 33, 10, 20, 300, 200),
    ("neptun01", 24, 34, 10, 20, 300, 200),
    ("pluto01", 25, 35, 10, 20, 300, 200), ("pluto01", 26, 36, 10, 20, 300, 200),
    ("pluto01", 27, 37, 10, 20, 300, 200),
    ("aster01", -1, 38, 10, 90, 300, 200), ("aster01", -2, 39, 10, 90, 300, 200),
    ("aster01", -3, 40, 10, 90, 300, 200),
    ("end02", ENDING_REGISTERED, 1, 5, 5, 300, 200),
    ("end01", ENDING_REGISTERED, 2, 23, 40, 320, 200),
    ("end03", ENDING_REGISTERED, 3, 5, 5, 300, 200),
]

# Screens shown outside briefings (d1x-rebirth titles.c, menu.h, newmenu.c,
# automap.c, credits.c, kmatrix.c).
OTHER_SCREENS = {
    "startup": ["iplogo1", "logo", "descent"],   # shown in order at launch
    "main_menu": "menu",                          # main menu and in-game menus
    "dialog": "scores",                           # background of pop-up menus / high scores
    "automap": "map",
    "credits": "stars",                           # also the multiplayer kill-matrix screen
    "exit": "warning",                            # shown when quitting the registered game
}

# descent.sng order (d1x-rebirth songs.h): the first five entries are fixed.
SONG_SLOTS = ["title", "briefing", "endlevel", "endgame", "credits"]
SONG_FIRST_LEVEL_SONG = len(SONG_SLOTS)

N_LEVELS, N_SECRET_LEVELS = 27, 3


def level_song_index(level, n_songs):
    """songs_play_level_song: pick the descent.sng entry for a level (secret levels < 0)."""
    n = (level - 1) if level > 0 else -level
    return SONG_FIRST_LEVEL_SONG + n % (n_songs - SONG_FIRST_LEVEL_SONG)


def build_levels_json(song_files, screen_file):
    def briefing(level):
        return [{"screen": screen_file(pcx), "message": msg, "text_box": [x, y, w, h]}
                for pcx, lvl, msg, x, y, w, h in BRIEFING_SCREENS if lvl == level]

    levels = {}
    for level in list(range(1, N_LEVELS + 1)) + [-s for s in range(1, N_SECRET_LEVELS + 1)]:
        rdl = f"level{level:02d}.rdl" if level > 0 else f"levelS{-level}.rdl"
        levels[str(level)] = {
            "rdl": rdl,
            "music": song_files[level_song_index(level, len(song_files))],
            "briefing": briefing(level),
        }

    other = {}
    for key, value in OTHER_SCREENS.items():
        other[key] = ([screen_file(v) for v in value] if isinstance(value, list)
                      else screen_file(value))

    return {
        "levels": levels,
        "intro_briefing": briefing(0),
        "ending_briefing": briefing(ENDING_REGISTERED),
        "music": dict(zip(SONG_SLOTS, song_files[:SONG_FIRST_LEVEL_SONG])),
        "screens": other,
    }


# --------------------------------------------------------------------------- #

def main():
    ap = argparse.ArgumentParser(description="Export screens and music from descent.hog.")
    ap.add_argument("hog", nargs="?", default="DESCENT.HOG", help="path to descent.hog")
    ap.add_argument("-o", "--outdir", default="hog_data", help="output folder")
    args = ap.parse_args()

    files = read_hog(args.hog)
    os.makedirs(os.path.join(args.outdir, "screens"), exist_ok=True)
    os.makedirs(os.path.join(args.outdir, "music"), exist_ok=True)

    screens = {}
    for name in sorted(n for n in files if n.endswith(".pcx")):
        base = name[:-4]
        try:
            w, h, pixels, palette = decode_pcx(files[name])
        except (ValueError, IndexError, struct.error) as e:
            print(f"  skipping {name}: {e}", file=sys.stderr)
            continue
        path = f"screens/{base}.png"
        write_indexed_png(os.path.join(args.outdir, path), w, h, pixels, palette)
        screens[base] = path

    music, looped = {}, []
    for name in sorted(n for n in files if n.endswith(".hmp")):
        base = name[:-4]
        try:
            mid, has_loop = hmp_to_midi(files[name])
        except (ValueError, IndexError, struct.error) as e:
            print(f"  skipping {name}: {e}", file=sys.stderr)
            continue
        # gameNN.hmp -> levelNN.mid (level songs; levels past 22 wrap around)
        out_base = "level" + base[4:] if re.fullmatch(r"game\d+", base) else base
        path = f"music/{out_base}.mid"
        with open(os.path.join(args.outdir, path), "wb") as f:
            f.write(mid)
        music[base] = path
        if has_loop:
            looped.append(out_base)

    sng = files.get("descent.sng")
    if sng is None:
        sys.exit("descent.sng not found in the HOG")
    song_files = []
    for line in sng.decode("latin1").splitlines():
        parts = line.split()
        if parts and parts[0].lower().endswith(".hmp"):
            song_files.append(music.get(parts[0].lower()[:-4]))
    if len(song_files) <= SONG_FIRST_LEVEL_SONG:
        sys.exit("descent.sng lists no level songs")

    def screen_file(base):
        if base not in screens:
            raise KeyError(f"{base}.pcx is not in the HOG")
        return screens[base]

    levels = build_levels_json(song_files, screen_file)
    with open(os.path.join(args.outdir, "levels.json"), "w", encoding="utf-8") as f:
        json.dump(levels, f, indent=1)

    print(f"Output: {os.path.abspath(args.outdir)}")
    print(f"  screens/  {len(screens)} PNGs")
    print(f"  music/    {len(music)} MIDI files"
          + (f" ({len(looped)} with loop points: {', '.join(looped)})" if looped else ""))
    print(f"  levels.json: {len(levels['levels'])} levels, "
          f"{len(song_files) - SONG_FIRST_LEVEL_SONG} level songs in descent.sng")


if __name__ == "__main__":
    main()
