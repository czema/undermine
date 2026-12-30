"""Make a robot texture's glow mask: white where it's a light, black elsewhere.

python make_glow_mask.py [--only red|green|blue] TEXTURE.png [...]

Writes TEXTURE_e.png beside each. A light is a pixel of nearly pure colour
(its second strongest channel under PURE of its strongest) that isn't too
dark; most paint is more mixed. --only takes lights of one colour, for robots
painted pure red (rbot021). As white as the pixel is bright. Repaint
the result by hand where it's wrong. An animation's first frame (NAME_0.png)
gets one mask for all its frames, white wherever any of them glows: the game
leaves out what's dark in the frame it shows. The game uses the masks listed in
GLOW_MASKS (public/src/robots.js).

Needs Pillow (pip install pillow).
"""
import argparse
import os

from PIL import Image, ImageChops

PURE, DARK = 0.3, 60
SPECK = 4  # pixels: fewer together aren't a light

ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
ap.add_argument('--only', choices=['red', 'green', 'blue'])
ap.add_argument('textures', nargs='+')
args = ap.parse_args()
only = args.only and ['red', 'green', 'blue'].index(args.only)


def glow(p):
    _, second, most = sorted(p)
    if only is not None and p[only] < most:
        return 0
    return most if most > DARK and second < PURE * most else 0


def patches(px, w, h, lit):
    """The connected patches of lit (or unlit) pixels, each a list of (x, y)."""
    seen = set()
    for start in ((x, y) for y in range(h) for x in range(w)):
        if start in seen or bool(px[start]) != lit:
            continue
        seen.add(start)
        patch = [start]
        for x, y in patch:
            for n in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
                if 0 <= n[0] < w and 0 <= n[1] < h and n not in seen and bool(px[n]) == lit:
                    seen.add(n)
                    patch.append(n)
        yield patch


def mask_of(path):
    img = Image.open(path).convert('RGB')
    rgb = img.tobytes()
    mask = Image.frombytes('L', img.size, bytes(glow(rgb[i:i + 3]) for i in range(0, len(rgb), 3)))
    px, (w, h) = mask.load(), img.size
    for patch in list(patches(px, w, h, True)):
        if len(patch) < SPECK:
            for p in patch:
                px[p] = 0
    # A light's hot middle is paler: bright patches inside a light are filled in.
    for patch in list(patches(px, w, h, False)):
        inside = all(0 < x < w - 1 and 0 < y < h - 1 for x, y in patch)
        if inside and min(max(img.getpixel(p)) for p in patch) > 150:
            for p in patch:
                px[p] = max(img.getpixel(p))
    return mask


for path in args.textures:
    mask = mask_of(path)
    if path.endswith('_0.png'):
        i = 0
        while os.path.exists(frame := f'{path[:-5]}{i}.png'):
            mask = ImageChops.lighter(mask, mask_of(frame))
            i += 1
        mask = mask.point(lambda v: 255 if v else 0)
    lit = sum(1 for v in mask.tobytes() if v)
    print(f'{path}: {lit} of {mask.width * mask.height} pixels glow')
    if lit:
        mask.save(path[:-4] + '_e.png')
