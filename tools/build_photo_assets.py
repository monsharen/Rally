#!/usr/bin/env python3
"""
Builds the photographic assets in public/photo from Poly Haven panoramas (CC0).

  python3 tools/build_photo_assets.py <dir with tonemapped 8k panorama jpgs> [atlas preview.jpg]

Panoramas: https://dl.polyhaven.org/file/ph-assets/HDRIs/extra/Tonemapped%20JPG/<id>.jpg

Two kinds of output:
  wall_<name>.jpg   A forest "elevation": the panorama unrolled into a flat strip by rectifying it
                    in 40-degree perspective segments, so a strip mapped onto a vertical wall beside
                    the road shows trees at true scale. Vertical axis is in metres (see WALLS).
  foliage.webp      2x2 atlas of foliage cut-outs (with alpha) for the 3D cards near the road.
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

Image.MAX_IMAGE_PIXELS = None
SRC = Path(sys.argv[1])
OUT = Path(__file__).resolve().parent.parent / "public" / "photo"
OUT.mkdir(parents=True, exist_ok=True)

EYE_BELOW = 2.1   # metres of wall below the camera's eye line (eye ~1.6 m + 0.5 m buried)
TOP_ELEV = 66.0   # degrees above the horizon at the top of a wall
SEG = 40.0        # degrees of azimuth per rectified segment
WALL_PX = 1024    # strip height in pixels

# name: (panorama, azimuth range as fractions of the panorama width, distance in metres to the
#        main content - sets the real-world scale, cyclic 360 strip?)
WALLS = {
    "decid_a": ("lush_dirt_path", 0.105, 0.50, 6.0, False),
    "decid_b": ("lush_dirt_path", 0.665, 0.985, 6.5, False),
    "decid_c": ("whipple_creek_regional_park_04", 0.02, 0.44, 8.0, False),
    "pine_a": ("misty_pines", 0.0, 1.0, 13.0, True),
    "pine_b": ("niederwihl_forest", 0.0, 1.0, 15.0, True),
}

_cache = {}


def pano(name):
    if name not in _cache:
        _cache[name] = np.asarray(Image.open(SRC / f"{name}.jpg").convert("RGB"), dtype=np.float32)
    return _cache[name]


def sample(img, az, el):
    """Bilinear lookup; az in turns (0..1, wraps), el in radians."""
    h, w, _ = img.shape
    x = (az % 1.0) * w - 0.5
    y = (0.5 - el / np.pi) * h - 0.5
    x0 = np.floor(x).astype(int)
    y0 = np.clip(np.floor(y).astype(int), 0, h - 2)
    fx = (x - x0)[..., None]
    fy = np.clip(y - y0, 0, 1)[..., None]
    xa, xb = x0 % w, (x0 + 1) % w
    top = img[y0, xa] * (1 - fx) + img[y0, xb] * fx
    bot = img[y0 + 1, xa] * (1 - fx) + img[y0 + 1, xb] * fx
    return top * (1 - fy) + bot * fy


def view(img, az_c, el_c, fov_deg, size):
    """Perspective (gnomonic) view centred on az_c (turns), el_c (degrees)."""
    f = 1.0 / np.tan(np.radians(fov_deg) / 2)
    u, v = np.meshgrid(np.linspace(-1, 1, size), np.linspace(1, -1, size))
    e = np.radians(el_c)
    # camera space (x right, y up, z forward) pitched up by e
    y = v * np.cos(e) + f * np.sin(e)
    z = -v * np.sin(e) + f * np.cos(e)
    az = az_c + np.arctan2(u, z) / (2 * np.pi)
    el = np.arctan2(y, np.hypot(u, z))
    return sample(img, az, el)


def build_wall(name, src, a0, a1, dist, cyclic):
    img = pano(src)
    top = np.tan(np.radians(TOP_ELEV)) * dist
    height_m = top + EYE_BELOW
    ppm = WALL_PX / height_m
    span = (a1 - a0) * 360.0
    nseg = max(1, round(span / SEG))
    seg = span / nseg
    half = np.tan(np.radians(seg / 2))
    seg_px = max(8, int(round(2 * half * dist * ppm)))
    ys = (top - (np.arange(WALL_PX) + 0.5) / ppm) / dist  # height above eye, in units of dist
    parts = []
    for s in range(nseg):
        centre = a0 + (s + 0.5) * seg / 360.0
        xs = ((np.arange(seg_px) + 0.5) / seg_px * 2 - 1) * half
        x, y = np.meshgrid(xs, ys)
        az = centre + np.arctan(x) / (2 * np.pi)
        el = np.arctan(y / np.sqrt(1 + x * x))
        parts.append(sample(img, az, el))
    strip = np.concatenate(parts, axis=1)
    Image.fromarray(strip.clip(0, 255).astype(np.uint8)).save(OUT / f"wall_{name}.jpg", quality=86)
    return {"file": f"wall_{name}.jpg", "height": round(height_m, 2), "length": round(strip.shape[1] / ppm, 2),
            "eye": EYE_BELOW, "mirror": not cyclic}


def lum(a):
    return a @ np.array([0.3, 0.59, 0.11], dtype=np.float32)


def blur(mask, r):
    return np.asarray(Image.fromarray((mask * 255).clip(0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(r)), dtype=np.float32) / 255


def smooth(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def cutout(src, az, el, fov, mode, size=1024):
    """Foliage card: keeps real leaf silhouettes by keying out sky and deep gaps."""
    rgb = view(pano(src), az, el, fov, size)
    L = lum(rgb) / 255
    mn = rgb.min(axis=2) / 255
    sat = (rgb.max(axis=2) - rgb.min(axis=2)) / 255
    sky = smooth(0.62, 0.8, mn) * (1 - smooth(0.12, 0.3, sat))
    u, v = np.meshgrid(np.linspace(-1, 1, size), np.linspace(-1, 1, size))
    rng = np.random.default_rng(abs(hash((src, az))) % (2 ** 31))
    noise = blur(rng.random((size, size)).astype(np.float32), 40)
    noise = (noise - noise.min()) / (noise.max() - noise.min())
    if mode == "grass":
        # opaque at the base, ragged top edge that follows the plants' own brightness
        top = smooth(0.15, -0.35, v * -1 - 0.55 + noise * 0.9 + (0.35 - L) * 0.8)
        sides = smooth(1.0, 0.45, np.abs(u) + (noise - 0.5) * 0.9 + (0.3 - L) * 0.6 - v * 0.15)
        shape = top * sides
        alpha = shape
    else:
        gaps = smooth(0.03, 0.09, L) if mode == "dense" else smooth(0.07, 0.16, L)  # drop deep shadow between branches
        blob = smooth(1.0, 0.62, np.hypot(u, v) + (noise - 0.5) * 0.7)
        alpha = (1 - sky) * gaps * blob
    alpha = blur(alpha, 1.2)
    # bleed foliage colour into transparent pixels so mipmaps don't pick up sky-white fringes
    w = (alpha > 0.5).astype(np.float32)
    fill = np.stack([blur(rgb[..., c] / 255 * w, 24) for c in range(3)], axis=2) / (blur(w, 24)[..., None] + 1e-3)
    rgb = np.where(alpha[..., None] > 0.5, rgb, fill.clip(0, 1) * 255)
    return np.dstack([rgb, alpha * 255]).clip(0, 255).astype(np.uint8)


def main():
    walls = {name: build_wall(name, *spec) for name, spec in WALLS.items()}
    (OUT / "walls.json").write_text(json.dumps(walls, indent=2) + "\n")
    tiles = [
        cutout("lush_dirt_path", 0.21, 12, 30, "dense"),     # leafA: dense broadleaf
        cutout("lush_dirt_path", 0.655, 30, 30, "leaf"),     # leafB: branches against sky
        cutout("niederwihl_forest", 0.545, 33, 18, "leaf"),  # conifer boughs against sky
        cutout("lush_dirt_path", 0.40, -17, 30, "grass"),    # roadside weeds
    ]
    atlas = np.zeros((2048, 2048, 4), dtype=np.uint8)
    for i, t in enumerate(tiles):
        atlas[(i // 2) * 1024:(i // 2 + 1) * 1024, (i % 2) * 1024:(i % 2 + 1) * 1024] = t
    Image.fromarray(atlas, "RGBA").save(OUT / "foliage.webp", quality=88, method=4)
    # optional preview on a loud background for eyeballing the cut-outs
    bg = Image.new("RGBA", (2048, 2048), (140, 60, 140, 255))
    bg.alpha_composite(Image.fromarray(atlas, "RGBA"))
    if len(sys.argv) > 2:
        bg.convert("RGB").resize((1024, 1024)).save(sys.argv[2])
    print(json.dumps(walls))


main()
