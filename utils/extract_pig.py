#!/usr/bin/env python3
"""
Export everything in a registered Descent 1 PIG file (descent.pig, v1.4/1.5).

Usage:
    python extract_pig.py [descent.pig] [-p PALETTE] [-o OUTDIR] [--opaque]

Writes into OUTDIR (default: pig_data):
    textures/      every PIG bitmap as PNG (wall textures, sprites, gauges, ...)
    sounds/        every PIG sound as WAV (8-bit unsigned mono, 11025 Hz)
    models/        every polygon model as glTF 2.0 (model_NN.gltf)
    gamedata.json  the game-data tables, with bitmap and sound references
                   resolved to file paths relative to OUTDIR

The palette is read from PALETTE.256, either as a loose file or from
DESCENT.HOG in the same folder as the PIG. Pass -p to point at a different
.256 file or a .hog that contains one. No third-party packages are needed.

Coordinates: gamedata.json keeps Descent's native left-handed coordinates
(x right, y up, z forward), the same space RDL level geometry uses. glTF is
right-handed, so the exported models have z negated.

PIG layout:
    int32 header_offset
    game data (see read_game_data), from byte 4 up to header_offset
    at header_offset:
        int32 n_bitmaps, int32 n_sounds
        n_bitmaps * DiskBitmapHeader (17 bytes)
        n_sounds  * DiskSoundHeader  (20 bytes)
        bitmap/sound data (offsets are relative to the end of the headers)
"""

import argparse
import base64
import json
import math
import os
import struct
import sys
import zlib

# --------------------------------------------------------------------------- #
# Constants (Descent 1)
# --------------------------------------------------------------------------- #

# DiskBitmapHeader.dflags
DBM_FLAG_ABM = 64       # part of an animation; low 6 bits are the frame number
DBM_FLAG_LARGE = 128    # width += 256
DBM_NUM_FRAMES = 63

# bitmap flags
BM_FLAG_TRANSPARENT = 1
BM_FLAG_SUPER_TRANSPARENT = 2
BM_FLAG_RLE = 8
BM_FLAG_RLE_BIG = 32

TRANSPARENT_INDEX = 255
SUPER_TRANSPARENT_INDEX = 254

SOUND_SAMPLE_RATE = 11025

MAX_TEXTURES = 800
MAX_SOUNDS = 250
VCLIP_MAXNUM = 70
MAX_EFFECTS = 60
MAX_WALL_ANIMS = 30
MAX_ROBOT_TYPES = 30
MAX_ROBOT_JOINTS = 600
MAX_WEAPON_TYPES = 30
MAX_POWERUP_TYPES = 29
MAX_POLYGON_MODELS = 85
MAX_GAUGE_BMS = 80
MAX_OBJ_BITMAPS = 210
N_COCKPIT_BITMAPS = 4
MAX_OBJTYPE = 100
MAX_CONTROLCEN_GUNS = 4
MAX_BITMAP_FILES = 1800

MAX_GUNS = 8
NDL = 5                 # difficulty levels
N_ANIM_STATES = 5
MAX_SUBMODELS = 10
VCLIP_MAX_FRAMES = 30
MAX_CLIP_FRAMES = 20    # wall (door) animation frames

ANIM_STATE_NAMES = ["rest", "alert", "fire", "recoil", "flinch"]
WEAPON_RENDER_TYPES = {-1: "none", 0: "laser", 1: "blob", 2: "polymodel", 3: "vclip"}
OBJECT_TYPE_NAMES = {1: "robot", 2: "hostage", 3: "powerup", 4: "reactor",
                     5: "player", 6: "clutter", 7: "exit"}
CONTAINS_TYPE_NAMES = {2: "robot", 7: "powerup"}   # OBJ_ROBOT, OBJ_POWERUP
WALL_ANIM_FLAGS = {1: "explodes", 2: "blastable", 4: "tmap1", 8: "hidden"}


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #

class Reader:
    """Little-endian cursor over a bytes buffer."""

    def __init__(self, buf, pos=0):
        self.buf = buf
        self.pos = pos

    def read(self, fmt):
        vals = struct.unpack_from("<" + fmt, self.buf, self.pos)
        self.pos += struct.calcsize("<" + fmt)
        return vals

    def one(self, fmt):
        return self.read(fmt)[0]

    def i32(self):
        return self.one("i")

    def skip(self, n):
        self.pos += n


def fix(v):
    """16.16 fixed point -> float."""
    return round(v / 65536, 6)


def vec(vals):
    return [fix(v) for v in vals]


def angle(v):
    """fixang (65536 = full turn) -> degrees."""
    return round(v * 360 / 65536, 4)


def or_none(v, none=-1):
    return None if v == none else v


def flag_names(value, names):
    return [name for bit, name in names.items() if value & bit]


# --------------------------------------------------------------------------- #
# Palette
# --------------------------------------------------------------------------- #

def read_hog_file(hog_path, wanted):
    """Return the bytes of `wanted` from a Descent 1 HOG archive, or None."""
    with open(hog_path, "rb") as f:
        if f.read(3) != b"DHF":
            raise ValueError(f"{hog_path} is not a HOG file")
        while True:
            hdr = f.read(17)
            if len(hdr) < 17:
                return None
            name = hdr[:13].split(b"\0", 1)[0].decode("ascii", "replace")
            (length,) = struct.unpack("<i", hdr[13:17])
            if name.lower() == wanted.lower():
                return f.read(length)
            f.seek(length, os.SEEK_CUR)


def load_palette(pig_path, palette_arg):
    data = None
    if palette_arg:
        if palette_arg.lower().endswith(".hog"):
            data = read_hog_file(palette_arg, "palette.256")
        else:
            with open(palette_arg, "rb") as f:
                data = f.read()
    else:
        folder = os.path.dirname(os.path.abspath(pig_path))
        for entry in os.listdir(folder):
            if entry.lower() == "palette.256":
                with open(os.path.join(folder, entry), "rb") as f:
                    data = f.read()
                break
        else:
            for entry in os.listdir(folder):
                if entry.lower() == "descent.hog":
                    data = read_hog_file(os.path.join(folder, entry), "palette.256")
                    break
    if not data or len(data) < 768:
        sys.exit("Could not find PALETTE.256 (loose or in DESCENT.HOG). Use -p.")
    # VGA palette: 6-bit components (0..63) -> scale to 0..255
    return [min(255, c * 255 // 63) for c in data[:768]]


# --------------------------------------------------------------------------- #
# PIG directory (bitmap and sound headers)
# --------------------------------------------------------------------------- #

def read_directory(buf):
    (header_offset,) = struct.unpack_from("<i", buf, 0)
    if not 4 < header_offset < len(buf):
        sys.exit("This is not a registered v1.4+ PIG (no game-data section). "
                 "v1.0 and shareware PIGs are not supported.")
    r = Reader(buf, header_offset)
    n_bitmaps, n_sounds = r.read("ii")
    if not (0 < n_bitmaps < 10000 and 0 <= n_sounds < 10000):
        sys.exit("Unrecognized PIG format.")
    data_start = r.pos + n_bitmaps * 17 + n_sounds * 20

    bitmaps = []
    for _ in range(n_bitmaps):
        name, dflags, w, h, flags, avg, off = r.read("8sBBBBBi")
        if dflags & DBM_FLAG_LARGE:
            w += 256
        bitmaps.append(dict(name=name.split(b"\0", 1)[0].decode("ascii", "replace"),
                            dflags=dflags, w=w, h=h, flags=flags, avg=avg,
                            offset=data_start + off))
    sounds = []
    for _ in range(n_sounds):
        name, length, data_length, off = r.read("8siii")
        sounds.append(dict(name=name.split(b"\0", 1)[0].decode("ascii", "replace"),
                           length=length, data_length=data_length,
                           offset=data_start + off))
    return header_offset, bitmaps, sounds


# --------------------------------------------------------------------------- #
# Bitmaps -> PNG
# --------------------------------------------------------------------------- #

def decode_bitmap(buf, bm):
    w, h, flags, off = bm["w"], bm["h"], bm["flags"], bm["offset"]
    if not flags & BM_FLAG_RLE:
        return buf[off:off + w * h]

    # RLE: int32 total size, then per-row compressed lengths, then rows.
    pos = off + 4
    if flags & BM_FLAG_RLE_BIG:
        row_sizes = struct.unpack_from(f"<{h}H", buf, pos)
        pos += 2 * h
    else:
        row_sizes = buf[pos:pos + h]
        pos += h

    out = bytearray()
    for size in row_sizes:
        row = bytearray()
        i, end = pos, pos + size
        while i < end:
            c = buf[i]
            i += 1
            if c == 0xE0:                 # end-of-row marker
                break
            if (c & 0xE0) == 0xE0:        # run: count in low 5 bits
                row += bytes([buf[i]]) * (c & 0x1F)
                i += 1
            else:
                row.append(c)
        row = row[:w]
        row += bytes([TRANSPARENT_INDEX]) * (w - len(row))
        out += row
        pos += size
    return bytes(out)


def write_png(path, w, h, pixels, palette, alpha_of):
    """alpha_of: palette index -> alpha for indices that are not opaque."""
    raw = bytearray()
    for y in range(h):
        raw.append(0)  # filter: none
        for x in range(w):
            idx = pixels[y * w + x]
            r, g, b = palette[idx * 3:idx * 3 + 3]
            raw += bytes((r, g, b, alpha_of.get(idx, 255)))

    def chunk(tag, data):
        c = struct.pack(">I", len(data)) + tag + data
        return c + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    png = (b"\x89PNG\r\n\x1a\n"
           + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0))
           + chunk(b"IDAT", zlib.compress(bytes(raw), 9))
           + chunk(b"IEND", b""))
    with open(path, "wb") as f:
        f.write(png)


def write_wav(path, samples):
    with open(path, "wb") as f:
        f.write(b"RIFF" + struct.pack("<I", 36 + len(samples)) + b"WAVE")
        f.write(b"fmt " + struct.pack("<IHHIIHH", 16, 1, 1, SOUND_SAMPLE_RATE,
                                      SOUND_SAMPLE_RATE, 1, 8))
        f.write(b"data" + struct.pack("<I", len(samples)) + samples)
        if len(samples) % 2:
            f.write(b"\0")


def safe_filename(name):
    return "".join(ch if ch.isalnum() or ch in "-_." else "_" for ch in name) or "unnamed"


def unique_name(name, index, used):
    fname = safe_filename(name)
    if fname.lower() in used:           # avoid case-insensitive clobbering on Windows
        fname = f"{fname}_{index}"
    used.add(fname.lower())
    return fname


def export_bitmaps(buf, bitmaps, palette, outdir, opaque):
    """
    Write every bitmap. Returns (paths, holes): paths maps PIG index ->
    relative path (or None); holes is the set of PIG indices with hole pixels.

    Alpha encoding:
        0    transparent (index 255 in a transparent bitmap): an overlay shows
             the texture underneath through it
        1    hole (index 254 in a super-transparent bitmap): cuts through both
             the overlay and the texture underneath. Invisible in any viewer,
             but distinguishable from 0 after a normal browser image load.
        255  opaque
    """
    os.makedirs(os.path.join(outdir, "textures"), exist_ok=True)
    used = set()
    paths = []
    holes = set()
    for i, bm in enumerate(bitmaps):
        name = bm["name"]
        if bm["dflags"] & DBM_FLAG_ABM:
            name += "_%d" % (bm["dflags"] & DBM_NUM_FRAMES)
        fname = unique_name(name, i, used)
        path = None
        if bm["w"] and bm["h"]:
            try:
                pixels = decode_bitmap(buf, bm)
            except (struct.error, IndexError) as e:
                print(f"  skipping bitmap {name}: {e}", file=sys.stderr)
                pixels = b""
            if len(pixels) >= bm["w"] * bm["h"]:
                alpha_of = {}
                if not opaque:
                    if bm["flags"] & BM_FLAG_TRANSPARENT:
                        alpha_of[TRANSPARENT_INDEX] = 0
                    if (bm["flags"] & BM_FLAG_SUPER_TRANSPARENT
                            and SUPER_TRANSPARENT_INDEX in pixels[:bm["w"] * bm["h"]]):
                        alpha_of[SUPER_TRANSPARENT_INDEX] = 1
                        holes.add(i)
                path = f"textures/{fname}.png"
                write_png(os.path.join(outdir, path), bm["w"], bm["h"],
                          pixels, palette, alpha_of)
            else:
                print(f"  skipping bitmap {name}: truncated data", file=sys.stderr)
        paths.append(path)
    return paths, holes


def export_sounds(buf, sounds, outdir):
    """Write every sound; return a list mapping PIG sound index -> relative path."""
    os.makedirs(os.path.join(outdir, "sounds"), exist_ok=True)
    used = set()
    paths = []
    for i, snd in enumerate(sounds):
        fname = unique_name(snd["name"], i, used)
        data = buf[snd["offset"]:snd["offset"] + snd["data_length"]]
        if snd["length"] != snd["data_length"] or len(data) != snd["data_length"]:
            print(f"  skipping sound {snd['name']}: compressed or truncated", file=sys.stderr)
            paths.append(None)
            continue
        path = f"sounds/{fname}.wav"
        write_wav(os.path.join(outdir, path), data)
        paths.append(path)
    return paths


# --------------------------------------------------------------------------- #
# Game data
# --------------------------------------------------------------------------- #

def read_game_data(buf, header_offset):
    """
    Parse the game-data section (byte 4 up to header_offset) into raw tables.

    Order and sizes (all arrays are fixed-size; counts say how many are used):
        int NumTextures; ushort Textures[800]; tmap_info TmapInfo[800] (26 B)
        ubyte Sounds[250], AltSounds[250]
        int Num_vclips; vclip Vclip[70] (82 B)
        int Num_effects; eclip Effects[60] (130 B)
        int Num_wall_anims; wclip WallAnims[30] (66 B)
        int N_robot_types; robot_info Robot_info[30] (486 B)
        int N_robot_joints; jointpos Robot_joints[600] (8 B)
        int N_weapon_types; weapon_info Weapon_info[30] (115 B)
        int N_powerup_types; powerup_info Powerup_info[29] (16 B)
        int N_polygon_models; polymodel Polygon_models[N] (734 B); model data
        ushort Gauges[80]; int Dying_modelnums[85], Dead_modelnums[85]
        ushort ObjBitmaps[210]; short ObjBitmapPtrs[210]
        player_ship (132 B); int Num_cockpits; ushort cockpit_bitmap[4]
        ubyte Sounds[250], AltSounds[250] (repeated)
        int Num_total_object_types; ubyte ObjType[100], ObjId[100]; fix ObjStrength[100]
        int First_multi_bitmap_num; int N_controlcen_guns
        vector controlcen_gun_points[4], controlcen_gun_dirs[4]
        int exit_modelnum, destroyed_exit_modelnum
        ushort GameBitmapXlat[1800] (low-memory substitutions; not exported)
    """
    r = Reader(buf, 4)
    g = {}

    n = r.i32()
    g["textures"] = r.read(f"{MAX_TEXTURES}H")[:n]
    g["tmap_info"] = []
    for i in range(MAX_TEXTURES):
        filename, flags, lighting, damage, eclip = r.read("13sBiii")
        if i < n:
            g["tmap_info"].append(dict(flags=flags, lighting=lighting,
                                       damage=damage, eclip=eclip))
    g["sounds"] = r.read(f"{MAX_SOUNDS}B")
    g["alt_sounds"] = r.read(f"{MAX_SOUNDS}B")

    r.i32()   # Num_vclips: 0 in the shipped PIG even though the records are filled
    g["vclips"] = [read_vclip(r) for _ in range(VCLIP_MAXNUM)]

    n = r.i32()
    g["effects"] = [read_eclip(r) for _ in range(MAX_EFFECTS)][:n]

    n = r.i32()
    g["wall_anims"] = [read_wclip(r) for _ in range(MAX_WALL_ANIMS)][:n]

    n = r.i32()
    g["robots"] = [read_robot(r) for _ in range(MAX_ROBOT_TYPES)][:n]
    if any(rb["marker"] != 0xABCD for rb in g["robots"]):
        sys.exit("Robot record missing 0xABCD marker: unexpected PIG layout")

    n = r.i32()
    g["robot_joints"] = [r.read("hhhh") for _ in range(MAX_ROBOT_JOINTS)][:n]

    n = r.i32()
    g["weapons"] = [read_weapon(r) for _ in range(MAX_WEAPON_TYPES)][:n]

    n = r.i32()
    g["powerups"] = [dict(zip(("vclip", "hit_sound", "size", "light"), r.read("iiii")))
                     for _ in range(MAX_POWERUP_TYPES)][:n]

    n = r.i32()
    g["models"] = [read_polymodel(r) for _ in range(n)]
    for m in g["models"]:
        m["data"] = buf[r.pos:r.pos + m["data_size"]]
        r.skip(m["data_size"])

    g["gauges"] = r.read(f"{MAX_GAUGE_BMS}H")
    g["dying_models"] = r.read(f"{MAX_POLYGON_MODELS}i")
    g["dead_models"] = r.read(f"{MAX_POLYGON_MODELS}i")
    g["obj_bitmaps"] = r.read(f"{MAX_OBJ_BITMAPS}H")
    g["obj_bitmap_ptrs"] = r.read(f"{MAX_OBJ_BITMAPS}h")

    model, expl_vclip, *fixes = r.read("ii7i")
    guns = [r.read("iii") for _ in range(MAX_GUNS)]
    g["player_ship"] = dict(model=model, expl_vclip=expl_vclip, fixes=fixes, guns=guns)

    n = r.i32()
    g["cockpits"] = r.read(f"{N_COCKPIT_BITMAPS}H")[:n]

    r.skip(2 * MAX_SOUNDS)   # Sounds/AltSounds again (identical copy)

    n = r.i32()
    types = r.read(f"{MAX_OBJTYPE}B")
    ids = r.read(f"{MAX_OBJTYPE}B")
    strengths = r.read(f"{MAX_OBJTYPE}i")
    g["object_types"] = list(zip(types, ids, strengths))[:n]

    g["first_multi_bitmap"] = r.i32()
    n_guns = r.i32()
    points = [r.read("iii") for _ in range(MAX_CONTROLCEN_GUNS)]
    dirs = [r.read("iii") for _ in range(MAX_CONTROLCEN_GUNS)]
    g["reactor_guns"] = list(zip(points, dirs))[:n_guns]
    g["exit_model"], g["destroyed_exit_model"] = r.read("ii")

    r.skip(2 * MAX_BITMAP_FILES)
    if r.pos != header_offset:
        sys.exit(f"Game data parse ended at {r.pos}, expected {header_offset}: "
                 "unexpected PIG layout")
    return g


def read_vclip(r):
    play_time, n_frames, frame_time, flags, sound = r.read("iiiih")
    frames = r.read(f"{VCLIP_MAX_FRAMES}H")
    light = r.i32()
    return dict(play_time=play_time, n_frames=n_frames, frame_time=frame_time,
                flags=flags, sound=sound,
                frames=frames[:max(0, min(n_frames, VCLIP_MAX_FRAMES))], light=light)


def read_eclip(r):
    vc = read_vclip(r)
    r.skip(8)   # time_left, frame_count (runtime state)
    (wall_tex, obj_tex, flags, crit, dest_bm, dest_vclip, dest_eclip, dest_size,
     sound, segnum, sidenum) = r.read("hhiiiiiiiii")
    return dict(vclip=vc, wall_texture=wall_tex, object_texture=obj_tex, flags=flags,
                crit_effect=crit, dest_texture=dest_bm, dest_vclip=dest_vclip,
                dest_effect=dest_eclip, dest_size=dest_size, sound=sound,
                segnum=segnum, sidenum=sidenum)


def read_wclip(r):
    play_time, n_frames = r.read("ih")
    frames = r.read(f"{MAX_CLIP_FRAMES}h")
    open_sound, close_sound, flags = r.read("hhh")
    filename = r.one("13s").split(b"\0", 1)[0].decode("ascii", "replace")
    r.skip(1)
    return dict(play_time=play_time, frames=frames[:max(0, n_frames)],
                open_sound=open_sound, close_sound=close_sound,
                flags=flags, filename=filename)


def read_robot(r):
    d = {}
    d["model"], d["n_guns"] = r.read("ii")
    d["gun_points"] = [r.read("iii") for _ in range(MAX_GUNS)]
    d["gun_submodels"] = r.read(f"{MAX_GUNS}B")
    (d["exp1_vclip"], d["exp1_sound"], d["exp2_vclip"], d["exp2_sound"],
     d["weapon"]) = r.read("hhhhh")
    (d["contains_id"], d["contains_count"], d["contains_prob"],
     d["contains_type"]) = r.read("bbbb")
    d["score"] = r.i32()
    d["lighting"], d["strength"], d["mass"], d["drag"] = r.read("iiii")
    for key in ("field_of_view", "firing_wait", "turn_time", "fire_power",
                "shield", "max_speed", "circle_distance"):
        d[key] = r.read(f"{NDL}i")
    d["rapidfire_count"] = r.read(f"{NDL}b")
    d["evade_speed"] = r.read(f"{NDL}b")
    (d["cloak_type"], d["attack_type"], d["boss_flag"]) = r.read("bbb")
    (d["see_sound"], d["attack_sound"], d["claw_sound"]) = r.read("BBB")
    d["anim_states"] = [[r.read("hh") for _ in range(N_ANIM_STATES)]
                        for _ in range(MAX_GUNS + 1)]
    d["marker"] = r.one("I")   # always 0xABCD in used records
    return d


def read_weapon(r):
    d = {}
    (d["render_type"], d["model"], d["model_inner"], d["persistent"],
     d["flash_vclip"]) = r.read("bbbbb")
    d["flash_sound"] = r.one("h")
    d["robot_hit_vclip"] = r.one("b")
    d["robot_hit_sound"] = r.one("h")
    d["wall_hit_vclip"] = r.one("b")
    d["wall_hit_sound"] = r.one("h")
    (d["fire_count"], d["ammo_usage"], d["weapon_vclip"], d["destroyable"],
     d["matter"], d["bounce"], d["homing"]) = r.read("bbbbbbb")
    r.skip(3)
    d["energy_usage"], d["fire_wait"] = r.read("ii")
    d["bitmap"] = r.one("H")
    d["blob_size"], d["flash_size"], d["impact_size"] = r.read("iii")
    d["strength"] = r.read(f"{NDL}i")
    d["speed"] = r.read(f"{NDL}i")
    (d["mass"], d["drag"], d["thrust"], d["length_to_width_ratio"], d["light"],
     d["lifetime"], d["damage_radius"]) = r.read("iiiiiii")
    d["picture"] = r.one("H")
    return d


def read_polymodel(r):
    d = {}
    d["n_submodels"], d["data_size"] = r.read("ii")
    r.skip(4)   # model_data pointer
    d["sub_ptrs"] = r.read(f"{MAX_SUBMODELS}i")
    d["sub_offsets"] = [r.read("iii") for _ in range(MAX_SUBMODELS)]
    d["sub_norms"] = [r.read("iii") for _ in range(MAX_SUBMODELS)]
    d["sub_pnts"] = [r.read("iii") for _ in range(MAX_SUBMODELS)]
    d["sub_rads"] = r.read(f"{MAX_SUBMODELS}i")
    d["sub_parents"] = r.read(f"{MAX_SUBMODELS}B")
    d["sub_mins"] = [r.read("iii") for _ in range(MAX_SUBMODELS)]
    d["sub_maxs"] = [r.read("iii") for _ in range(MAX_SUBMODELS)]
    d["mins"] = r.read("iii")
    d["maxs"] = r.read("iii")
    d["rad"] = r.i32()
    d["n_textures"] = r.one("B")
    d["first_texture"] = r.one("H")
    d["simpler_model"] = r.one("B")
    return d


# --------------------------------------------------------------------------- #
# Polygon models -> glTF
# --------------------------------------------------------------------------- #

OP_EOF, OP_DEFPOINTS, OP_FLATPOLY, OP_TMAPPOLY = 0, 1, 2, 3
OP_SORTNORM, OP_RODBM, OP_SUBCALL, OP_DEFP_START, OP_GLOW = 4, 5, 6, 7, 8


def to_gl(v):
    """Descent (left-handed) fixed-point vector -> glTF (right-handed) floats."""
    return (v[0] / 65536, v[1] / 65536, -v[2] / 65536)


def interpret_submodel(data, start):
    """
    Walk one submodel's bytecode (not following SUBCALLs; children are
    exported as their own nodes). Returns a list of polygons:
        (material_key, [(pos, uv), ...], normal)
    material_key is ("tex", n) for model texture n or ("color", rgb15).
    """
    points = {}
    polys = []

    def w(p):
        return struct.unpack_from("<H", data, p)[0]

    def vtx(p):
        return struct.unpack_from("<iii", data, p)

    def walk(p, depth=0):
        if depth > 64:
            raise ValueError("SORTNORM nesting too deep")
        while True:
            op = w(p)
            if op == OP_EOF:
                return
            if op == OP_DEFPOINTS:
                n = w(p + 2)
                for i in range(n):
                    points[i] = vtx(p + 4 + i * 12)
                p += 4 + n * 12
            elif op == OP_DEFP_START:
                n, s = w(p + 2), w(p + 4)
                for i in range(n):
                    points[s + i] = vtx(p + 8 + i * 12)
                p += 8 + n * 12
            elif op in (OP_FLATPOLY, OP_TMAPPOLY):
                nv = w(p + 2)
                normal = vtx(p + 16)
                value = w(p + 28)
                idx = struct.unpack_from(f"<{nv}H", data, p + 30)
                p_uv = p + 30 + ((nv & ~1) + 1) * 2
                verts = []
                for k, vi in enumerate(idx):
                    if vi not in points:
                        raise ValueError(f"polygon uses undefined point {vi}")
                    uv = None
                    if op == OP_TMAPPOLY:
                        u, v, _l = struct.unpack_from("<iii", data, p_uv + k * 12)
                        uv = (u / 65536, v / 65536)
                    verts.append((points[vi], uv))
                key = ("tex", value) if op == OP_TMAPPOLY else ("color", value)
                polys.append((key, verts, normal))
                p = p_uv + (nv * 12 if op == OP_TMAPPOLY else 0)
            elif op == OP_SORTNORM:
                walk(p + w(p + 28), depth + 1)
                walk(p + w(p + 30), depth + 1)
                p += 32
            elif op == OP_RODBM:
                p += 36
            elif op == OP_SUBCALL:
                p += 20
            elif op == OP_GLOW:
                p += 4
            else:
                raise ValueError(f"unknown model opcode {op} at {p}")

    walk(start)
    return polys


def triangulate(verts, normal):
    """Fan-triangulate a convex polygon into glTF-space triangles, CCW-front."""
    pts = [(to_gl(p), uv) for p, uv in verts]
    n = to_gl(normal)
    tris = []
    for k in range(1, len(pts) - 1):
        a, b, c = pts[0], pts[k], pts[k + 1]
        e1 = [b[0][i] - a[0][i] for i in range(3)]
        e2 = [c[0][i] - a[0][i] for i in range(3)]
        cross = (e1[1] * e2[2] - e1[2] * e2[1],
                 e1[2] * e2[0] - e1[0] * e2[2],
                 e1[0] * e2[1] - e1[1] * e2[0])
        if sum(cross[i] * n[i] for i in range(3)) < 0:
            b, c = c, b
        tris.append((a, b, c))
    length = math.sqrt(sum(x * x for x in n)) or 1.0
    return tris, tuple(x / length for x in n)


def palette_color(palette, c):
    """Flat polygon colours in Descent 1 models are palette indices."""
    return [palette[c * 3 + k] / 255 for k in range(3)] + [1.0]


def srgb_to_linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def write_gltf(path, model, texture_files, texture_transparent, palette):
    """Write one polygon model as a self-contained .gltf (buffer embedded)."""
    data = model["data"]
    blob = bytearray()
    gltf = {"asset": {"version": "2.0", "generator": "extract_pig.py"},
            "scene": 0, "scenes": [{"nodes": []}], "nodes": [], "meshes": [],
            "materials": [], "accessors": [], "bufferViews": [], "buffers": []}
    material_index = {}

    def material_for(key):
        if key in material_index:
            return material_index[key]
        kind, value = key
        if kind == "tex":
            if value >= len(texture_files) or texture_files[value] is None:
                raise ValueError(f"polygon uses model texture {value}, which is missing")
            gltf.setdefault("images", []).append({"uri": "../" + texture_files[value]})
            gltf.setdefault("samplers", [{"magFilter": 9728, "minFilter": 9728}])
            gltf.setdefault("textures", []).append(
                {"sampler": 0, "source": len(gltf["images"]) - 1})
            mat = {"name": os.path.splitext(os.path.basename(texture_files[value]))[0],
                   "pbrMetallicRoughness": {
                       "baseColorTexture": {"index": len(gltf["textures"]) - 1},
                       "metallicFactor": 0.0, "roughnessFactor": 1.0}}
            if texture_transparent[value]:
                mat["alphaMode"] = "MASK"
        else:
            r, g, b, a = palette_color(palette, value)
            mat = {"name": f"color_{value:04x}",
                   "pbrMetallicRoughness": {
                       "baseColorFactor": [srgb_to_linear(r), srgb_to_linear(g),
                                           srgb_to_linear(b), a],
                       "metallicFactor": 0.0, "roughnessFactor": 1.0}}
        gltf["materials"].append(mat)
        material_index[key] = len(gltf["materials"]) - 1
        return material_index[key]

    def add_accessor(values, ncomp, with_bounds=False):
        while len(blob) % 4:
            blob.append(0)
        offset = len(blob)
        for v in values:
            blob.extend(struct.pack(f"<{ncomp}f", *v))
        gltf["bufferViews"].append({"buffer": 0, "byteOffset": offset,
                                    "byteLength": len(blob) - offset, "target": 34962})
        acc = {"bufferView": len(gltf["bufferViews"]) - 1, "componentType": 5126,
               "count": len(values), "type": {2: "VEC2", 3: "VEC3"}[ncomp]}
        if with_bounds:
            acc["min"] = [min(v[i] for v in values) for i in range(ncomp)]
            acc["max"] = [max(v[i] for v in values) for i in range(ncomp)]
        gltf["accessors"].append(acc)
        return len(gltf["accessors"]) - 1

    n_sub = model["n_submodels"]
    for s in range(n_sub):
        node = {"name": f"submodel_{s}"}
        offset = to_gl(model["sub_offsets"][s])
        if any(offset):
            node["translation"] = list(offset)

        groups = {}
        for key, verts, normal in interpret_submodel(data, model["sub_ptrs"][s]):
            tris, n = triangulate(verts, normal)
            g = groups.setdefault(key, ([], [], []))
            for tri in tris:
                for pos, uv in tri:
                    g[0].append(pos)
                    g[1].append(n)
                    g[2].append(uv or (0.0, 0.0))
        if groups:
            prims = []
            for key, (pos, nrm, uv) in groups.items():
                attrs = {"POSITION": add_accessor(pos, 3, True),
                         "NORMAL": add_accessor(nrm, 3)}
                if key[0] == "tex":
                    attrs["TEXCOORD_0"] = add_accessor(uv, 2)
                prims.append({"attributes": attrs, "material": material_for(key)})
            gltf["meshes"].append({"name": f"submodel_{s}", "primitives": prims})
            node["mesh"] = len(gltf["meshes"]) - 1
        gltf["nodes"].append(node)

    for s in range(n_sub):
        parent = model["sub_parents"][s]
        if parent == 0xFF or parent >= n_sub or parent == s:
            gltf["scenes"][0]["nodes"].append(s)
        else:
            gltf["nodes"][parent].setdefault("children", []).append(s)

    gltf["buffers"].append({"byteLength": len(blob),
                            "uri": "data:application/octet-stream;base64,"
                                   + base64.b64encode(bytes(blob)).decode("ascii")})
    with open(path, "w", encoding="utf-8") as f:
        json.dump(gltf, f, separators=(",", ":"))


# --------------------------------------------------------------------------- #
# gamedata.json
# --------------------------------------------------------------------------- #

def build_gamedata(g, bitmap_paths, sound_paths, hole_paths, model_paths):
    def bmp(index):
        """1-based PIG bitmap index -> file path (0 = none)."""
        if not index:
            return None
        if index > len(bitmap_paths):
            raise ValueError(f"bitmap index {index} out of range")
        return bitmap_paths[index - 1]

    def snd(sound_id):
        """Game sound id -> file path (None for -1 / unmapped)."""
        if sound_id is None or sound_id < 0 or sound_id >= MAX_SOUNDS:
            return None
        pig_index = g["sounds"][sound_id]
        if pig_index == 255 or pig_index >= len(sound_paths):
            return None
        return sound_paths[pig_index]

    def vclip_frames(vc):
        return [bmp(f) for f in vc["frames"]]

    out = {}

    # Level textures: key = texture number (RDL tmap_num / tmap_num2 & 0x3FFF)
    textures = {}
    for tex_id, (bm_index, info) in enumerate(zip(g["textures"], g["tmap_info"])):
        t = {"file": bmp(bm_index), "lighting": fix(info["lighting"]),
             "damage": fix(info["damage"])}
        if info["flags"]:
            t["flags"] = info["flags"]
            if info["flags"] & 1:
                t["volatile"] = True
        e = info["eclip"]
        if 0 <= e < len(g["effects"]) and g["effects"][e]["vclip"]["n_frames"] > 1:
            vc = g["effects"][e]["vclip"]
            frames = vclip_frames(vc)
            if frames[0] != t["file"]:
                raise ValueError(f"texture {tex_id}: effect {e} does not start with its bitmap")
            t["effect"] = e
            t["frame_time"] = fix(vc["frame_time"])
            t["frames"] = frames
        # Image(s) contain hole pixels (alpha 1) that cut through the texture underneath
        if any(f in hole_paths for f in t.get("frames", [t["file"]])):
            t["supertransparent"] = True
        textures[str(tex_id)] = t
    out["textures"] = textures

    # Effects (eclips): animated wall/object textures and what they turn into
    effects = {}
    for i, e in enumerate(g["effects"]):
        vc = e["vclip"]
        if vc["n_frames"] <= 0:
            continue
        effects[str(i)] = {
            "frame_time": fix(vc["frame_time"]), "play_time": fix(vc["play_time"]),
            "frames": vclip_frames(vc),
            "texture": or_none(e["wall_texture"]),
            "object_texture": or_none(e["object_texture"]),
            "crit_effect": or_none(e["crit_effect"]),
            "destroyed_texture": or_none(e["dest_texture"]),
            "destroyed_vclip": or_none(e["dest_vclip"]),
            "destroyed_effect": or_none(e["dest_effect"]),
            "destroyed_size": fix(e["dest_size"]),
            "sound": snd(e["sound"]),
        }
    out["effects"] = effects

    # Video clips: explosions, powerups, muzzle flashes, ... (RDL vclip objects)
    vclips = {}
    for i, vc in enumerate(g["vclips"]):
        if vc["n_frames"] <= 0:
            continue
        vclips[str(i)] = {"frame_time": fix(vc["frame_time"]),
                          "play_time": fix(vc["play_time"]),
                          "frames": vclip_frames(vc),
                          "rod": bool(vc["flags"] & 1),
                          "light": fix(vc["light"]),
                          "sound": snd(vc["sound"])}
    out["vclips"] = vclips

    # Wall animations (doors etc.): key = RDL wall clip_num
    wall_anims = {}
    for i, wc in enumerate(g["wall_anims"]):
        if not wc["frames"]:
            continue
        wall_anims[str(i)] = {
            "name": wc["filename"].split(".")[0],
            "play_time": fix(wc["play_time"]),
            "textures": list(wc["frames"]),
            "frames": [textures[str(t)]["file"] if str(t) in textures else None
                       for t in wc["frames"]],
            "open_sound": snd(wc["open_sound"]), "close_sound": snd(wc["close_sound"]),
            "flags": flag_names(wc["flags"], WALL_ANIM_FLAGS)}
    out["wall_anims"] = wall_anims

    # Polygon models
    def model_textures(m):
        files = []
        for k in range(m["n_textures"]):
            ptr = g["obj_bitmap_ptrs"][m["first_texture"] + k]
            files.append(bmp(g["obj_bitmaps"][ptr]))
        return files

    models = {}
    for i, m in enumerate(g["models"]):
        models[str(i)] = {
            "file": model_paths[i],
            "submodels": m["n_submodels"],
            "radius": fix(m["rad"]), "mins": vec(m["mins"]), "maxs": vec(m["maxs"]),
            "textures": model_textures(m),
            "simpler_model": m["simpler_model"] - 1 if m["simpler_model"] else None,
            "dying_model": or_none(g["dying_models"][i]),
            "dead_model": or_none(g["dead_models"][i]),
            "submodel_info": [
                {"parent": or_none(m["sub_parents"][s], 0xFF),
                 "offset": vec(m["sub_offsets"][s]), "normal": vec(m["sub_norms"][s]),
                 "point": vec(m["sub_pnts"][s]), "radius": fix(m["sub_rads"][s]),
                 "mins": vec(m["sub_mins"][s]), "maxs": vec(m["sub_maxs"][s])}
                for s in range(m["n_submodels"])],
        }
    out["models"] = models

    # Robots: key = RDL robot object id
    joints = g["robot_joints"]
    robots = {}
    for i, rb in enumerate(g["robots"]):
        anim = []
        for gun_states in rb["anim_states"][:rb["n_guns"] + 1]:
            states = {}
            for name, (n, off) in zip(ANIM_STATE_NAMES, gun_states):
                states[name] = [{"submodel": j[0], "angles": [angle(a) for a in j[1:]]}
                                for j in joints[off:off + n]]
            anim.append(states)
        robots[str(i)] = {
            "model": rb["model"], "weapon": rb["weapon"],
            "guns": [{"point": vec(rb["gun_points"][k]), "submodel": rb["gun_submodels"][k]}
                     for k in range(rb["n_guns"])],
            "explosion_vclip": or_none(rb["exp1_vclip"]), "explosion_sound": snd(rb["exp1_sound"]),
            "death_vclip": or_none(rb["exp2_vclip"]), "death_sound": snd(rb["exp2_sound"]),
            "contains": ({"type": CONTAINS_TYPE_NAMES.get(rb["contains_type"], rb["contains_type"]),
                          "id": rb["contains_id"], "count": rb["contains_count"],
                          "probability": rb["contains_prob"]}
                         if rb["contains_count"] else None),
            "score": rb["score"], "lighting": fix(rb["lighting"]),
            "strength": fix(rb["strength"]), "mass": fix(rb["mass"]), "drag": fix(rb["drag"]),
            # Per difficulty level (trainee .. insane)
            "field_of_view": [fix(v) for v in rb["field_of_view"]],
            "firing_wait": [fix(v) for v in rb["firing_wait"]],
            "turn_time": [fix(v) for v in rb["turn_time"]],
            "fire_power": [fix(v) for v in rb["fire_power"]],
            "shield": [fix(v) for v in rb["shield"]],
            "max_speed": [fix(v) for v in rb["max_speed"]],
            "circle_distance": [fix(v) for v in rb["circle_distance"]],
            "rapidfire_count": list(rb["rapidfire_count"]),
            "evade_speed": list(rb["evade_speed"]),
            "cloak_type": rb["cloak_type"], "attack_type": rb["attack_type"],
            "boss": rb["boss_flag"],
            "see_sound": snd(rb["see_sound"]), "attack_sound": snd(rb["attack_sound"]),
            "claw_sound": snd(rb["claw_sound"]),
            # anim_states[0] = whole body, anim_states[k] = gun k-1
            "anim_states": anim,
        }
    out["robots"] = robots

    # Weapons
    weapons = {}
    for i, w in enumerate(g["weapons"]):
        weapons[str(i)] = {
            "render_type": WEAPON_RENDER_TYPES.get(w["render_type"], w["render_type"]),
            "model": w["model"] if w["render_type"] == 2 else None,
            "model_inner": or_none(w["model_inner"]) if w["render_type"] == 2 else None,
            "vclip": or_none(w["weapon_vclip"]) if w["render_type"] == 3 else None,
            "bitmap": bmp(w["bitmap"]) if w["render_type"] in (0, 1) else None,
            "picture": bmp(w["picture"]),
            "persistent": bool(w["persistent"]),
            "flash_vclip": or_none(w["flash_vclip"]), "flash_sound": snd(w["flash_sound"]),
            "robot_hit_vclip": or_none(w["robot_hit_vclip"]),
            "robot_hit_sound": snd(w["robot_hit_sound"]),
            "wall_hit_vclip": or_none(w["wall_hit_vclip"]),
            "wall_hit_sound": snd(w["wall_hit_sound"]),
            "fire_count": w["fire_count"], "ammo_usage": w["ammo_usage"],
            "destroyable": bool(w["destroyable"]), "matter": bool(w["matter"]),
            "bounce": bool(w["bounce"]), "homing": bool(w["homing"]),
            "energy_usage": fix(w["energy_usage"]), "fire_wait": fix(w["fire_wait"]),
            "blob_size": fix(w["blob_size"]), "flash_size": fix(w["flash_size"]),
            "impact_size": fix(w["impact_size"]),
            "strength": [fix(v) for v in w["strength"]],
            "speed": [fix(v) for v in w["speed"]],
            "mass": fix(w["mass"]), "drag": fix(w["drag"]), "thrust": fix(w["thrust"]),
            "length_to_width_ratio": fix(w["length_to_width_ratio"]),
            "light": fix(w["light"]), "lifetime": fix(w["lifetime"]),
            "damage_radius": fix(w["damage_radius"]),
        }
    out["weapons"] = weapons

    # Powerups: key = RDL powerup object id
    out["powerups"] = {str(i): {"vclip": p["vclip"], "hit_sound": snd(p["hit_sound"]),
                                "size": fix(p["size"]), "light": fix(p["light"])}
                       for i, p in enumerate(g["powerups"])}

    ps = g["player_ship"]
    names = ("mass", "drag", "max_thrust", "reverse_thrust", "brakes", "wiggle",
             "max_rotthrust")
    out["player_ship"] = {"model": ps["model"], "explosion_vclip": ps["expl_vclip"],
                          **{n: fix(v) for n, v in zip(names, ps["fixes"])},
                          "gun_points": [vec(v) for v in ps["guns"]]}

    out["reactor"] = {"guns": [{"point": vec(p), "direction": vec(d)}
                               for p, d in g["reactor_guns"]]}
    out["exit"] = {"model": g["exit_model"], "destroyed_model": g["destroyed_exit_model"]}

    # Object palette used by the level editor: type, id, strength
    out["object_types"] = [{"type": OBJECT_TYPE_NAMES.get(t, t), "id": i, "strength": fix(s)}
                           for t, i, s in g["object_types"]]

    out["gauges"] = {str(i): bmp(b) for i, b in enumerate(g["gauges"]) if b}
    out["cockpits"] = [bmp(b) for b in g["cockpits"]]
    # First entry of the object-bitmap table used for multiplayer ship colours
    out["first_multi_bitmap"] = g["first_multi_bitmap"]

    # Game sound ids -> files
    out["sounds"] = {str(i): snd(i) for i in range(MAX_SOUNDS) if snd(i)}
    return out


# --------------------------------------------------------------------------- #

def main():
    ap = argparse.ArgumentParser(description="Export a Descent 1 PIG file.")
    ap.add_argument("pig", nargs="?", default="DESCENT.PIG", help="path to descent.pig")
    ap.add_argument("-p", "--palette", help="PALETTE.256 file, or a .hog containing it")
    ap.add_argument("-o", "--outdir", default="pig_data", help="output folder")
    ap.add_argument("--opaque", action="store_true",
                    help="do not make palette indices 254/255 transparent")
    args = ap.parse_args()

    with open(args.pig, "rb") as f:
        buf = f.read()
    palette = load_palette(args.pig, args.palette)
    header_offset, bitmaps, sounds = read_directory(buf)
    g = read_game_data(buf, header_offset)
    os.makedirs(args.outdir, exist_ok=True)

    bitmap_paths, holes = export_bitmaps(buf, bitmaps, palette, args.outdir, args.opaque)
    hole_paths = {bitmap_paths[i] for i in holes}
    sound_paths = export_sounds(buf, sounds, args.outdir)

    os.makedirs(os.path.join(args.outdir, "models"), exist_ok=True)
    model_paths = []
    for i, m in enumerate(g["models"]):
        tex_files, tex_transparent = [], []
        for k in range(m["n_textures"]):
            b = g["obj_bitmaps"][g["obj_bitmap_ptrs"][m["first_texture"] + k]]
            tex_files.append(bitmap_paths[b - 1] if b else None)
            tex_transparent.append(bool(b) and bool(bitmaps[b - 1]["flags"] &
                                   (BM_FLAG_TRANSPARENT | BM_FLAG_SUPER_TRANSPARENT)))
        path = f"models/model_{i:02d}.gltf"
        try:
            write_gltf(os.path.join(args.outdir, path), m, tex_files, tex_transparent, palette)
            model_paths.append(path)
        except (ValueError, struct.error) as e:
            print(f"  skipping model {i}: {e}", file=sys.stderr)
            model_paths.append(None)

    gamedata = build_gamedata(g, bitmap_paths, sound_paths, hole_paths, model_paths)
    with open(os.path.join(args.outdir, "gamedata.json"), "w", encoding="utf-8") as f:
        json.dump(gamedata, f, indent=1)

    print(f"Output: {os.path.abspath(args.outdir)}")
    print(f"  textures/  {sum(p is not None for p in bitmap_paths)} of {len(bitmaps)} bitmaps")
    print(f"  sounds/    {sum(p is not None for p in sound_paths)} of {len(sounds)} sounds")
    print(f"  models/    {sum(p is not None for p in model_paths)} of {len(g['models'])} models")
    print(f"  gamedata.json: {len(gamedata['textures'])} textures, "
          f"{len(gamedata['effects'])} effects, {len(gamedata['vclips'])} vclips, "
          f"{len(gamedata['wall_anims'])} wall anims, {len(gamedata['robots'])} robots, "
          f"{len(gamedata['weapons'])} weapons, {len(gamedata['powerups'])} powerups")


if __name__ == "__main__":
    main()
