"""Fit an HD replacement texture to the game's rules, and report what was wrong.

python fit_texture.py NEW.png ORIGINAL.png [-o OUT.png] [--scale 4]

ORIGINAL is the original image the new one replaces (e.g. a 64x64 from
assets/textures/orig/). The output:

- is exactly ORIGINAL's size times --scale (default 4: 64x64 -> 256x256),
  RGBA 8-bit, with no metadata (colour profile, text, content credentials);
- has its solid area (alpha >= 128) scaled and moved onto the original's,
  so it lines up wherever the game uses it (the game's UVs are fractions
  of the image);
- has nearly solid alpha (250-254) snapped to 255 and near-clear (1-2) to 0;
- for hole textures (the original has alpha 1, "supertransparent"), has
  alpha exactly 0, 1 or 255: resampled without blending, then snapped.

Needs Pillow (pip install pillow). Default output: NEW_fit.png next to NEW.
"""
import argparse
import os
import struct

from PIL import Image


def chunks(path):
    """PNG chunk types in the file, other than the image data's."""
    with open(path, 'rb') as f:
        data = f.read()
    if data[:8] != b'\x89PNG\r\n\x1a\n':
        return ['(not a PNG)']
    out, p = [], 8
    while p + 8 <= len(data):
        n, t = struct.unpack('>I4s', data[p:p + 8])
        out.append(t.decode('latin-1'))
        p += 12 + n
    return [t for t in out if t not in ('IHDR', 'PLTE', 'IDAT', 'IEND')]


def solid_box(img):
    """(x0, y0, x1, y1), x1/y1 exclusive, of the pixels with alpha >= 128."""
    return img.getchannel('A').point(lambda a: 255 if a >= 128 else 0).getbbox()


def at_original_scale(box, k):
    return ' '.join(f'{v / k:g}' for v in box)


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('new')
    ap.add_argument('original')
    ap.add_argument('-o', '--out')
    ap.add_argument('--scale', type=int, default=4)
    args = ap.parse_args()
    out_path = args.out or os.path.splitext(args.new)[0] + '_fit.png'

    src, orig = Image.open(args.new), Image.open(args.original)
    k = args.scale
    size = (orig.width * k, orig.height * k)
    extra = chunks(args.new)
    print(f'{args.new}: {src.width}x{src.height} {src.mode}, {os.path.getsize(args.new):,} bytes'
          + (f', metadata chunks dropped: {" ".join(extra)}' if extra else ''))
    if src.width < size[0] or src.height < size[1]:
        print(f'  WARNING: smaller than {size[0]}x{size[1]}: it will be scaled up (blurry)')
    src, orig = src.convert('RGBA'), orig.convert('RGBA')
    holes = orig.getchannel('A').histogram()[1] > 0

    want = tuple(v * k for v in solid_box(orig))
    have = solid_box(src)
    if not have:
        raise SystemExit('  nothing solid (alpha >= 128) in the new image')
    sx = (want[2] - want[0]) / (have[2] - have[0])
    sy = (want[3] - want[1]) / (have[3] - have[1])
    fx, fy = size[0] / src.width, size[1] / src.height
    print(f'  solid area at original scale: {at_original_scale([v * (fx if i % 2 == 0 else fy) for i, v in enumerate(have)], k)}'
          f' (original: {at_original_scale(want, k)})')
    if abs(sx / sy - 1) > 0.02:
        print(f'  WARNING: its shape differs from the original\'s: stretched {sx / sy:.1%} wide-to-tall to fit;'
              ' ask the artist to match the outline if that shows')

    # Scaled with premultiplied alpha, so clear pixels' colour doesn't bleed
    # into the edges; hole textures' alpha is codes, so it isn't blended.
    w, h = round(src.width * sx), round(src.height * sy)
    scaled = src.convert('RGBa').resize((w, h), Image.LANCZOS).convert('RGBA')
    if holes:
        scaled.putalpha(src.getchannel('A').resize((w, h), Image.NEAREST))
    out = Image.new('RGBA', size, (0, 0, 0, 0))
    out.paste(scaled, (round(want[0] - have[0] * sx), round(want[1] - have[1] * sy)))

    before = out.getchannel('A').histogram()
    if holes:
        snap = lambda a: 255 if a >= 128 else 1 if a == 1 else 0
    else:
        snap = lambda a: 255 if a >= 250 else 0 if a <= 2 else a
    out.putalpha(out.getchannel('A').point(snap))
    near = sum(before[250:255]) if not holes else sum(before[2:255])
    if near:
        print(f'  alpha snapped on {near:,} pixels' + (' (hole texture: 0, 1 or 255 only)' if holes else ' (250-254 -> 255)'))

    got = solid_box(out)
    print(f'  result solid area: {at_original_scale(got, k)}'
          + ('' if got == want else f' (off by up to {max(abs(a - b) for a, b in zip(got, want))} px at {size[0]}x{size[1]})'))
    out.save(out_path, optimize=True)
    print(f'  wrote {out_path}: {size[0]}x{size[1]} RGBA, {os.path.getsize(out_path):,} bytes')


if __name__ == '__main__':
    main()
