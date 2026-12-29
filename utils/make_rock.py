"""Makes a tiling grey rock texture and its normal map from one height field.

  python make_rock.py OUT_DIR NAME [--seed 7] [--size 256] [--strength 1.0] [--mean 123] [--spread 15.7] [--plain] [--shine 0.1]

Writes NAME.png, NAME_n.png (normal map, OpenGL style: green is up the image).
Needs numpy and Pillow.
"""
import argparse
import numpy as np
from PIL import Image

ap = argparse.ArgumentParser()
ap.add_argument('out'); ap.add_argument('name')
ap.add_argument('--seed', type=int, default=7)
ap.add_argument('--size', type=int, default=256)
ap.add_argument('--strength', type=float, default=1.0, help='how deep the relief is')
ap.add_argument('--mean', type=float, default=123, help='average brightness, 0-255')
ap.add_argument('--spread', type=float, default=15.7, help='contrast (standard deviation)')
ap.add_argument('--plain', action='store_true', help='only faint stains: no cracks or hollows in the picture')
ap.add_argument('--shine', type=float, default=0.1, help='0 (matte) to 1')
a = ap.parse_args()
rng = np.random.default_rng(a.seed)
N = a.size * 2 # worked out at twice the size
yy, xx = np.mgrid[0:N, 0:N] / N # 0 to 1 across the tile; everything wraps

def noise(freq):
    """Smooth noise, about -1 to 1, `freq` lumps across, wrapping."""
    g = rng.uniform(-1, 1, (freq, freq))
    def axis(t):
        i = np.floor(t * freq).astype(int); f = t * freq - i
        return i % freq, (i + 1) % freq, f * f * f * (f * (f * 6 - 15) + 10)
    x0, x1, u = axis(xx); y0, y1, v = axis(yy)
    return (g[y0, x0] * (1 - u) + g[y0, x1] * u) * (1 - v) + (g[y1, x0] * (1 - u) + g[y1, x1] * u) * v

def fbm(freq, octaves, gain=0.5):
    return sum(noise(freq * 2 ** o) * gain ** o for o in range(octaves))

def blur(h, r):
    """Gaussian blur, wrapping; r in fractions of the tile."""
    f = np.fft.fftfreq(N) * N
    k = np.exp(-2 * (np.pi * r) ** 2 * (f[:, None] ** 2 + f[None, :] ** 2))
    return np.fft.ifft2(np.fft.fft2(h) * k).real

def chisel(n, warp, tilt):
    """Broken rock: `n` lumps, each a leaning face, meeting in valleys (0 to 1 high)."""
    px, py = rng.random(n), rng.random(n)
    gx, gy, base = rng.normal(0, tilt, n), rng.normal(0, tilt, n), rng.uniform(-0.5, 0.5, n)
    wx, wy = xx + warp * fbm(3, 5, 0.6), yy + warp * fbm(3, 5, 0.6)
    k, h = np.sqrt(n), np.full((N, N), -99.0) # (k: distances in lumps)
    for i in range(n):
        dx = ((wx - px[i] + 0.5) % 1 - 0.5) * k; dy = ((wy - py[i] + 0.5) % 1 - 0.5) * k * 1.35 # (wider than tall: layered)
        r = np.hypot(dx, dy)
        h = np.maximum(h, base[i] + (gx[i] * dx + gy[i] * dy) / (1 + 0.3 * r * r) - 0.9 * r)
    return (h - h.min()) / (h.max() - h.min())

ridges = sum((1 - np.abs(noise(5 * 2 ** o)) * 2) * 0.5 ** o for o in range(5))
crack = np.exp(-(blur(noise(3) + 0.5 * fbm(6, 5, 0.6), 0.002) / 0.035) ** 2) * np.clip(noise(4) * 1.6, 0, 1) # (a few, not all the way across)
height = chisel(9, 0.10, 0.55) * 2.6 + chisel(45, 0.06, 0.6) * 1.2 + chisel(220, 0.03, 0.6) * 0.5 + ridges * 0.10 + fbm(8, 6, 0.6) * 0.16 - crack * 0.22
height = blur(height, 0.0025)
height *= 0.05 * a.strength # in fractions of the tile

def down(img): return img.reshape(a.size, 2, a.size, 2, -1).mean((1, 3))

# The normals: how the height changes across, and up the image.
dx = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) * N / 2
dy = (np.roll(height, -1, 0) - np.roll(height, 1, 0)) * N / 2
n = down(np.dstack([-dx, dy, np.ones_like(dx)]) / np.sqrt(dx * dx + dy * dy + 1)[..., None])
n /= np.linalg.norm(n, axis=2, keepdims=True)

# The colour: no light and shade (the game does that), only darker hollows and cracks, and stains.
hollow = lambda r: np.clip((height - blur(height, r)) / (height - blur(height, r)).std(), -2.5, 2)
grey = 6 * hollow(0.05) + 5 * hollow(0.012) + 9 * fbm(3, 4) + 6 * fbm(20, 5, 0.8) - 16 * crack
if a.plain: grey = 9 * fbm(2, 4) + 4 * fbm(32, 4, 0.8)
grey = down(grey)[..., 0]
grey = np.clip((grey - grey.mean()) * a.spread / grey.std() + a.mean, 0, 255)

Image.fromarray(np.rint(grey).astype(np.uint8)).convert('RGBA').save(f'{a.out}/{a.name}.png', optimize=True)
matte = np.full(n.shape[:2], max(2, 255 * (1 - a.shine))) # (the alpha)
Image.fromarray(np.rint(np.dstack([n * 127.5 + 127.5, matte])).astype(np.uint8)).save(f'{a.out}/{a.name}_n.png', optimize=True)
print(f'mean {grey.mean():.1f}, spread {grey.std():.1f}; normals lean {np.degrees(np.arccos(n[..., 2])).mean():.0f} degrees on average, {np.degrees(np.arccos(n[..., 2])).max():.0f} at most')
