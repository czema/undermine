"""Makes ceil015, a stone floor of slabs, two to a tile, and its normal map.

  python make_slabs.py OUT_DIR NAME [--slope 50] [--groove 0.6] [--seed 1] [--shine 0.4]

Writes NAME.png, plain stone with darker grout and no light or shade, and
NAME_n.png (green is up the image), which has the grooves. The grooves are
where the original's are, measured in its 64 pixels. Needs numpy and Pillow.
"""
import argparse
import numpy as np
from PIL import Image

ap = argparse.ArgumentParser()
ap.add_argument('out'); ap.add_argument('name')
ap.add_argument('--slope', type=float, default=50, help="how steep the grooves' sides are, in degrees")
ap.add_argument('--groove', type=float, default=0.6, help="the grout's brightness, of the slabs' (1: no darker)")
ap.add_argument('--seed', type=int, default=1)
ap.add_argument('--shine', type=float, default=0.4, help="the worn edges', 0 (matte) to 1; the slabs' faces have a fifth, the grout none")
a = ap.parse_args()
rng = np.random.default_rng(a.seed)
SIZE, OVER = 256, 4
N = SIZE * OVER
yy, xx = (np.mgrid[0:N, 0:N] + 0.5) * 64 / N # (in the original's pixels)

# Grooves: the middle of each, half its flat bottom, and half its whole width.
BOTTOM, HALF = 1.3, 3.9
def away(t, middle, every): return np.abs((t - middle + every / 2) % every - every / 2)
d = np.minimum(away(xx, 32.9, 64), away(yy, 17.9, 32)) # to the nearest groove's middle
def smooth(t): t = np.clip(t, 0, 1); return t * t * (3 - 2 * t)
rise = np.tan(np.radians(a.slope)) * (HALF - BOTTOM) / 1.5 # (smooth()'s steepest is 1.5)
height = rise * smooth((d - BOTTOM) / (HALF - BOTTOM))

def grain(freq):
    """Smooth random specks, about -1 to 1, `freq` across, wrapping."""
    f = np.fft.fftfreq(N) * N
    h = np.fft.ifft2(np.fft.fft2(rng.normal(size=(N, N))) * np.exp(-(f[:, None] ** 2 + f[None, :] ** 2) / (2 * (freq / 2) ** 2))).real
    return h / h.std()
height = height + 0.05 * grain(40) + 0.02 * grain(110) # (stone isn't glass)

def down(img): return img.reshape(SIZE, OVER, SIZE, OVER, -1).mean((1, 3))
dx = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) * N / 128
dy = (np.roll(height, -1, 0) - np.roll(height, 1, 0)) * N / 128
n = down(np.dstack([-dx, dy, np.ones_like(dx)]) / np.sqrt(dx * dx + dy * dy + 1)[..., None])
n /= np.linalg.norm(n, axis=2, keepdims=True)

stone = 50 + 2.5 * grain(70) + 1.5 * grain(6)
red = np.clip(grain(60) - 1.6, 0, 1) * 9 # (the original's rusty flecks, faintly)
grout = 1 - (1 - a.groove) * (1 - smooth((d - BOTTOM + 0.4) / 1.2))
rgb = down(np.dstack([stone + red, stone - red * 0.3, stone - red * 0.3]) * grout[..., None])
Image.fromarray(np.rint(np.clip(rgb, 0, 255)).astype(np.uint8)).convert('RGBA').save(f'{a.out}/{a.name}.png', optimize=True)
worn = smooth((d - BOTTOM + 0.4) / 1.2) * (1 - 0.8 * smooth((d - HALF) / 0.8))
matte = np.maximum(2, 255 * (1 - a.shine * down(worn)[..., 0])) # (the alpha)
Image.fromarray(np.rint(np.dstack([n * 127.5 + 127.5, matte])).astype(np.uint8)).save(f'{a.out}/{a.name}_n.png', optimize=True)
lean = np.degrees(np.arccos(n[..., 2]))
print(f'mean {rgb.mean():.1f}, spread {rgb.std():.1f}; grooves lean {np.percentile(lean, 98):.0f} degrees')
