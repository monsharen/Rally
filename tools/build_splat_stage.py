#!/usr/bin/env python3
"""
Derives driving data for a Gaussian-splat scene: where the ground is, where the obstacles are,
and a line to drive along.

  python3 tools/build_splat_stage.py <dir with SOG chunk folders> <chunk> [<chunk> ...] <out dir>

Reads SOG (v2) chunks as downloaded from a SuperSplat streamed scene, and writes:
  ground.bin   int16 little-endian heights in centimetres, row-major [z][x]; blocked cells are
               raised into walls so the physics heightfield keeps the car on scanned ground
  ground.json  grid layout, the drive line and spawn
  ground.png   preview (green = drivable, red = blocked)
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

CELL = 0.5          # metres per grid cell
WALL = 2.2          # metres a blocked cell is raised
src, chunks, out = Path(sys.argv[1]), sys.argv[2:-1], Path(sys.argv[-1])
out.mkdir(parents=True, exist_ok=True)


def load_positions(d):
    m = json.loads((d / "meta.json").read_text())
    n = m["count"]
    lo = np.asarray(Image.open(d / "means_l.webp").convert("RGBA")).reshape(-1, 4)[:n, :3].astype(np.float64)
    hi = np.asarray(Image.open(d / "means_u.webp").convert("RGBA")).reshape(-1, 4)[:n, :3].astype(np.float64)
    mn, mx = np.array(m["means"]["mins"]), np.array(m["means"]["maxs"])
    v = mn + (mx - mn) * (lo + hi * 256) / 65535
    return np.sign(v) * (np.exp(np.abs(v)) - 1)


# SuperSplat shows these scenes rotated 180 degrees about Z (the raw data is Y-down).
p = np.concatenate([load_positions(src / c) for c in chunks]) * np.array([-1.0, -1.0, 1.0])

# The scanner's path is near y = 0, so the ground it walked on is a dense layer a bit below.
band = p[(p[:, 1] > -3.5) & (p[:, 1] < 0)]
hist, edges = np.histogram(band[:, 1], bins=70)
ground_y = float(edges[np.argmax(hist)] + (edges[1] - edges[0]) / 2)

near = p[np.abs(p[:, 1] - ground_y) < 0.35]
x0, z0 = np.floor(np.percentile(near[:, 0], 0.5)) - 4, np.floor(np.percentile(near[:, 2], 0.5)) - 4
x1, z1 = np.ceil(np.percentile(near[:, 0], 99.5)) + 4, np.ceil(np.percentile(near[:, 2], 99.5)) + 4
nx, nz = int((x1 - x0) / CELL) + 1, int((z1 - z0) / CELL) + 1

ix = np.round((p[:, 0] - x0) / CELL).astype(int)
iz = np.round((p[:, 2] - z0) / CELL).astype(int)
inside = (ix >= 0) & (ix < nx) & (iz >= 0) & (iz < nz)
rel = p[:, 1] - ground_y


def count(mask):
    grid = np.zeros((nz, nx))
    np.add.at(grid, (iz[mask & inside], ix[mask & inside]), 1)
    return grid


def box(grid, r):
    """Box filter with radius r cells."""
    pad = np.pad(grid, r, mode="edge")
    acc = np.zeros_like(grid, dtype=np.float64)
    for dz in range(2 * r + 1):
        for dx in range(2 * r + 1):
            acc += pad[dz:dz + grid.shape[0], dx:dx + grid.shape[1]]
    return acc / (2 * r + 1) ** 2


floor = count(np.abs(rel) < 0.3)
solid = count((rel > 0.45) & (rel < 2.0))
# Drivable: scanned floor with nothing standing on it; cleaned up so stray splats don't block or open cells.
drivable = (box(floor, 1) >= 1.5) & (box(solid, 1) < 1.2)
drivable = box(drivable.astype(float), 1) > 0.55      # drop specks
drivable = box(drivable.astype(float), 1) > 0.99      # keep a margin from edges and obstacles

# Local floor height (the quay isn't perfectly level): mean of floor splats, smoothed.
sum_y = np.zeros((nz, nx))
m = (np.abs(rel) < 0.3) & inside
np.add.at(sum_y, (iz[m], ix[m]), p[m, 1])
height = np.where(floor > 0, sum_y / np.maximum(floor, 1), ground_y)
weight = box((floor > 0).astype(float), 3)
height = np.where(weight > 0.05, box(np.where(floor > 0, height, 0.0), 3) / np.maximum(weight, 1e-6), ground_y)
height = np.where(drivable, height, ground_y + WALL)

# Drive line: principal axis of the drivable area.
zz, xx = np.nonzero(drivable)
pts = np.stack([xx * CELL + x0, zz * CELL + z0], axis=1)
centre = pts.mean(axis=0)
_, _, vt = np.linalg.svd(pts - centre, full_matrices=False)
axis = vt[0] if vt[0][0] > 0 else -vt[0]
along = (pts - centre) @ axis
a, b = np.percentile(along, [3, 97])
start, end = centre + axis * a, centre + axis * b

(out / "ground.bin").write_bytes(np.round(height * 100).astype("<i2").tobytes())
(out / "ground.json").write_text(json.dumps({
    "cell": CELL, "nx": nx, "nz": nz, "originX": float(x0), "originZ": float(z0), "groundY": round(ground_y, 3),
    "start": [round(float(start[0]), 2), round(float(start[1]), 2)],
    "end": [round(float(end[0]), 2), round(float(end[1]), 2)],
}, indent=2) + "\n")
preview = np.zeros((nz, nx, 3), np.uint8)
preview[..., 1] = drivable * 200
preview[..., 0] = (~drivable) * np.clip(solid * 60, 0, 255).astype(np.uint8)
Image.fromarray(preview).resize((nx * 3, nz * 3), Image.NEAREST).save(out / "ground.png")
print(f"ground y {ground_y:.2f}, grid {nx}x{nz}, drivable {drivable.mean():.0%}, line {np.linalg.norm(end - start):.0f} m", start, end)
