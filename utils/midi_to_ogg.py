#!/usr/bin/env python3
"""
Render MIDI files (from extract_hog_media.py) to Ogg Vorbis.

Usage:
    python midi_to_ogg.py [MUSIC_DIR] [-o OUTDIR] [-s SOUNDFONT] [-q QUALITY]

Every *.mid in MUSIC_DIR (default: hog_data/music) is synthesized with
FluidSynth and a General MIDI SoundFont, peak-normalized to -1 dBFS and
encoded with FFmpeg's libvorbis as OUTDIR/<name>.ogg (default: next to the
.mid files). 44.1 kHz stereo.

Loop points: songs with a loop (MIDI CC110 = loop start, CC111 = loop end,
the markers Descent's HMP files carry) get LOOPSTART and LOOPLENGTH Vorbis
comments in samples, the convention many game engines read. The audio
itself is rendered once, start to finish, without repeating the loop.

External tools (not Python packages):
    fluidsynth  https://github.com/FluidSynth/fluidsynth/releases
    ffmpeg      winget install Gyan.FFmpeg
    SoundFont   default: Roland SC-55 SoundFont by EmperorGrieferus, saved as
                %LOCALAPPDATA%\\Programs\\fluidsynth\\SC-55.sf2
                (https://archive.org/details/sc-55_202507); any other .sf2 in
                that folder (e.g. GeneralUser-GS.sf2) is used if it is missing
Each is looked for on PATH and in the usual install folders, or pass
--fluidsynth / --ffmpeg / -s.
"""

import argparse
import glob
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile

RATE = 44100
LOCAL = os.environ.get("LOCALAPPDATA", "")


def find_tool(name, given, patterns):
    if given:
        return given
    found = shutil.which(name)
    if found:
        return found
    for p in patterns:
        hits = sorted(glob.glob(p, recursive=True))
        if hits:
            return hits[-1]
    sys.exit(f"Cannot find {name}; pass its path on the command line.")


def read_varlen(data, pos):
    value = 0
    while True:
        b = data[pos]
        pos += 1
        value = (value << 7) | (b & 0x7F)
        if not b & 0x80:
            return value, pos


def midi_loop_seconds(path):
    """Return (loop_start, loop_end) in seconds from CC110/CC111, or None."""
    with open(path, "rb") as f:
        data = f.read()
    if data[:4] != b"MThd":
        return None
    ntracks, division = struct.unpack(">HH", data[10:14])
    pos = 8 + struct.unpack(">I", data[4:8])[0]
    tempos = []          # (tick, microseconds per quarter)
    marks = {}           # controller -> earliest tick
    for _ in range(ntracks):
        length = struct.unpack(">I", data[pos + 4:pos + 8])[0]
        p, end = pos + 8, pos + 8 + length
        pos = end
        tick, status = 0, 0
        while p < end:
            delta, p = read_varlen(data, p)
            tick += delta
            if data[p] & 0x80:
                status = data[p]
                p += 1
            if status == 0xFF:
                kind = data[p]
                n, p = read_varlen(data, p + 1)
                if kind == 0x51:
                    tempos.append((tick, int.from_bytes(data[p:p + 3], "big")))
                p += n
            elif status in (0xF0, 0xF7):
                n, p = read_varlen(data, p)
                p += n
            else:
                hi = status & 0xF0
                if hi == 0xB0 and data[p] in (110, 111):
                    marks[data[p]] = min(marks.get(data[p], tick), tick)
                p += 1 if hi in (0xC0, 0xD0) else 2
    if 110 not in marks or 111 not in marks:
        return None
    tempos.sort()
    if not tempos or tempos[0][0] > 0:
        tempos.insert(0, (0, 500000))

    def seconds(t):
        s, last_tick, us = 0.0, 0, tempos[0][1]
        for tt, tu in tempos[1:]:
            if tt >= t:
                break
            s += (tt - last_tick) * us / division / 1e6
            last_tick, us = tt, tu
        return s + (t - last_tick) * us / division / 1e6

    return seconds(marks[110]), seconds(marks[111])


def peak_db(ffmpeg, wav):
    out = subprocess.run([ffmpeg, "-hide_banner", "-nostats", "-i", wav,
                          "-af", "astats=measure_perchannel=none", "-f", "null", "-"],
                         capture_output=True, text=True).stderr
    # astats works in float, so peaks above 0 dBFS are reported (volumedetect
    # converts to 16-bit first and would report 0 dB for clipped renders).
    m = re.search(r"Peak level dB:\s*(-?[\d.]+)", out)
    return float(m.group(1)) if m else 0.0


def main():
    ap = argparse.ArgumentParser(description="Render MIDI files to Ogg Vorbis.")
    ap.add_argument("music_dir", nargs="?", default=os.path.join("hog_data", "music"))
    ap.add_argument("-o", "--outdir", help="output folder (default: music_dir)")
    ap.add_argument("-s", "--soundfont", help="General MIDI .sf2/.sf3 SoundFont")
    ap.add_argument("-q", "--quality", type=float, default=5,
                    help="Vorbis quality, -1..10 (default 5, about 160 kbit/s)")
    ap.add_argument("--fluidsynth")
    ap.add_argument("--ffmpeg")
    args = ap.parse_args()

    fluidsynth = find_tool("fluidsynth", args.fluidsynth,
                           [os.path.join(LOCAL, "Programs", "fluidsynth", "**", "fluidsynth.exe")])
    ffmpeg = find_tool("ffmpeg", args.ffmpeg,
                       [os.path.join(LOCAL, "Microsoft", "WinGet", "Packages", "Gyan.FFmpeg*", "**", "ffmpeg.exe")])
    sf_dir = os.path.join(LOCAL, "Programs", "fluidsynth")
    soundfont = args.soundfont or find_tool("soundfont", None,
                                            [os.path.join(sf_dir, "SC-55.sf2"),
                                             os.path.join(sf_dir, "*.sf2")])
    outdir = args.outdir or args.music_dir
    os.makedirs(outdir, exist_ok=True)

    mids = sorted(glob.glob(os.path.join(args.music_dir, "*.mid")))
    if not mids:
        sys.exit(f"No .mid files in {args.music_dir}")
    with tempfile.TemporaryDirectory() as tmp:
        for mid in mids:
            name = os.path.splitext(os.path.basename(mid))[0]
            wav = os.path.join(tmp, name + ".wav")
            subprocess.run([fluidsynth, "-n", "-i", "-q", "-g", "0.5", "-r", str(RATE),
                            "-o", "audio.file.format=float",  # no clipping before normalizing
                            "-F", wav, "-T", "wav", soundfont, mid],
                           check=True, stdout=subprocess.DEVNULL)
            gain = -1.0 - peak_db(ffmpeg, wav)
            cmd = [ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-i", wav,
                   "-af", f"volume={gain:.2f}dB", "-c:a", "libvorbis",
                   "-q:a", str(args.quality), "-metadata", f"title={name}"]
            loop = midi_loop_seconds(mid)
            if loop:
                start = round(loop[0] * RATE)
                cmd += ["-metadata", f"LOOPSTART={start}",
                        "-metadata", f"LOOPLENGTH={round(loop[1] * RATE) - start}"]
            out = os.path.join(outdir, name + ".ogg")
            subprocess.run(cmd + [out], check=True)
            note = f"  loop {loop[0]:.2f}s-{loop[1]:.2f}s" if loop else ""
            print(f"{out}  [{os.path.basename(soundfont)}] ({os.path.getsize(out) // 1024} KB, gain {gain:+.1f} dB){note}")
    print(f"Rendered {len(mids)} songs.")


if __name__ == "__main__":
    main()
