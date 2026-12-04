#!/usr/bin/env python3
"""
Derives driving data for a Gaussian-splat scene: where the ground is, where the walls are, and
the route to drive.

  python3 tools/build_splat_stage.py <dir with SOG chunk folders> <chunk>[,<chunk>...] <out dir>
                                      [--scale S] [--route "x,z;x,z;..."]

Reads SOG (v2) chunks as downloaded from a SuperSplat streamed scene.
  --scale  enlarges the whole scene (the game applies the same factor to the splats); useful when
           a pedestrian street is too narrow for a car
  --route  a few waypoints in (scaled) scene metres, picked off ground.png: start, places to
           pass through, finish. The route between them is path-found along the streets,
           preferring wide, gently sloping ground. Without it, the route is the long axis of
           the drivable area.

Writes:
  ground.bin   int16 little-endian ground heights in centimetres, row-major [z][x]
  ground.json  grid layout, the route (x, y, z points, about 1 m apart) and a guard rail down each
               side of it (x, z points): smooth walls that follow the scanned walls and obstacles
  ground.png   preview: drivable ground shaded by height, obstacles red, 10 m grid, route yellow,
               rails white
"""
import argparse
import heapq
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

CELL = 0.5          # metres per grid cell
BIN = 0.2           # metres per height bin
RAIL_MAX = 7.0      # metres: furthest a guard rail stands from the route
RAIL_MARGIN = 0.15  # metres a guard rail stands in front of the wall it follows
CORRIDOR = 2.3      # metres either side of the route that are always kept open and smooth
ap = argparse.ArgumentParser()
ap.add_argument("src", type=Path)
ap.add_argument("chunks")
ap.add_argument("out", type=Path)
ap.add_argument("--scale", type=float, default=1.0)
ap.add_argument("--route")
args = ap.parse_args()
src, chunks, out, route_arg, SCALE = args.src, args.chunks.split(","), args.out, args.route, args.scale
out.mkdir(parents=True, exist_ok=True)


def load_positions(d):
    m = json.loads((d / "meta.json").read_text())
    n = m["count"]
    lo = np.asarray(Image.open(d / "means_l.webp").convert("RGBA")).reshape(-1, 4)[:n, :3].astype(np.float64)
    hi = np.asarray(Image.open(d / "means_u.webp").convert("RGBA")).reshape(-1, 4)[:n, :3].astype(np.float64)
    mn, mx = np.array(m["means"]["mins"]), np.array(m["means"]["maxs"])
    v = mn + (mx - mn) * (lo + hi * 256) / 65535
    return np.sign(v) * (np.exp(np.abs(v)) - 1)


def box(grid, r):
    """Box filter (mean) with radius r cells over the last two axes' first two dims."""
    pad = np.pad(grid, [(r, r), (r, r)] + [(0, 0)] * (grid.ndim - 2), mode="edge")
    acc = np.zeros(grid.shape, dtype=np.float32 if grid.ndim == 3 else np.float64)
    for dz in range(2 * r + 1):
        for dx in range(2 * r + 1):
            acc += pad[dz:dz + grid.shape[0], dx:dx + grid.shape[1]]
    return acc / (2 * r + 1) ** 2


# SuperSplat shows these scenes rotated 180 degrees about Z (the raw data is Y-down).
p = np.concatenate([load_positions(src / c) for c in chunks]) * np.array([-1.0, -1.0, 1.0]) * SCALE

# Work inside the densely scanned region.
x0, x1 = np.floor(np.percentile(p[:, 0], 1)) - 4, np.ceil(np.percentile(p[:, 0], 99)) + 4
z0, z1 = np.floor(np.percentile(p[:, 2], 1)) - 4, np.ceil(np.percentile(p[:, 2], 99)) + 4
y0 = max(np.percentile(p[:, 1], 0.5), -60.0)
y1 = min(np.percentile(p[:, 1], 99.5), 40.0)
nx, nz, ny = int((x1 - x0) / CELL) + 1, int((z1 - z0) / CELL) + 1, int((y1 - y0) / BIN) + 1
ix = np.round((p[:, 0] - x0) / CELL).astype(int)
iz = np.round((p[:, 2] - z0) / CELL).astype(int)
iy = np.floor((p[:, 1] - y0) / BIN).astype(int)
inside = (ix >= 0) & (ix < nx) & (iz >= 0) & (iz < nz) & (iy >= 0) & (iy < ny)
ix, iz, iy, py = ix[inside], iz[inside], iy[inside], p[inside, 1]

# Splat counts per column of space. A floor is a dense thin layer; walls spread thinly up the column.
vol = np.zeros((nz, nx, ny), dtype=np.float32)
np.add.at(vol, (iz, ix, iy), 1)
vol = box(vol, 1) * 9
vol = vol + np.roll(vol, 1, axis=2)                                  # 40 cm slabs
peak = vol.max(axis=2)
strong = vol >= np.maximum(3.0, 0.45 * peak[..., None])
has_floor = strong.any(axis=2)
floor_bin = np.argmax(strong, axis=2)                                # lowest strong layer
height = floor_bin * BIN + y0

# Fill columns with no floor from their neighbours, then smooth.
filled, known = np.where(has_floor, height, 0.0), has_floor.astype(float)
for _ in range(40):
    w = box(known, 1)
    grow = (known == 0) & (w > 0)
    if not grow.any():
        break
    filled = np.where(grow, box(filled * known, 1) / np.maximum(w, 1e-6), filled)
    known = np.where(grow, 1.0, known)
height = np.where(known > 0, filled, float(np.median(height[has_floor])))
smooth_h = box(height, 1)

# Per cell: splats lying on the floor versus standing on it.
rel = py - smooth_h[iz, ix]
floor = np.zeros((nz, nx))
solid = np.zeros((nz, nx))
np.add.at(floor, (iz[np.abs(rel) < 0.3], ix[np.abs(rel) < 0.3]), 1)
m = (rel > 0.45) & (rel < 2.0)
np.add.at(solid, (iz[m], ix[m]), 1)
step = np.abs(height - smooth_h)
density = np.median(floor[floor > 0])
obstacle = (solid > 0.35 * density) | ~has_floor
free = has_floor & (box(floor, 1) >= 0.2 * density) & (step < 0.4) & ~obstacle
free = box(free.astype(float), 1) > 0.5               # close pinholes, drop specks
drivable = box(free.astype(float), 1) > 0.99          # keep a margin from walls
ground = smooth_h.copy()

# Distance (in cells) from each drivable cell to the nearest wall, by repeated erosion.
clear = np.zeros((nz, nx))
cur = drivable.copy()
while cur.any() and clear.max() < 40:
    clear += cur
    cur = box(cur.astype(float), 1) > 0.99

to_cell = lambda x, z: (int(round((z - z0) / CELL)), int(round((x - x0) / CELL)))


def nearest_open(x, z):
    cz, cx = to_cell(x, z)
    zz, xx = np.nonzero(drivable)
    k = np.argmin((zz - cz) ** 2 + (xx - cx) ** 2)
    return int(zz[k]), int(xx[k])


def find_path(a, b):
    """Cheapest way between two cells: short, but keeping to wide streets and away from steps."""
    start, goal = nearest_open(*a), nearest_open(*b)
    cost = {start: 0.0}
    prev = {}
    heap = [(0.0, start)]
    while heap:
        c, cur = heapq.heappop(heap)
        if cur == goal:
            break
        if c > cost[cur]:
            continue
        for dz in (-1, 0, 1):
            for dx in (-1, 0, 1):
                nxt = (cur[0] + dz, cur[1] + dx)
                if (dz or dx) and 0 <= nxt[0] < nz and 0 <= nxt[1] < nx and has_floor[nxt]:
                    d = np.hypot(dz, dx) * CELL
                    grade = abs(smooth_h[nxt] - smooth_h[cur]) / d
                    w = d * (1 + 3.0 / (0.5 + clear[nxt]))             # hug the middle
                    w *= 1 if drivable[nxt] else 12                   # squeeze past obstacles only if we must
                    w *= 1 + 40 * max(0.0, grade - 0.12) ** 2 * 25    # steps and stairs are expensive
                    if c + w < cost.get(nxt, np.inf):
                        cost[nxt] = c + w
                        prev[nxt] = cur
                        heapq.heappush(heap, (c + w, nxt))
    if goal not in prev and goal != start:
        raise SystemExit(f"no way from {a} to {b}")
    path = [goal]
    while path[-1] != start:
        path.append(prev[path[-1]])
    return [(cx * CELL + x0, cz * CELL + z0) for cz, cx in reversed(path)]


if route_arg:
    pts = [tuple(map(float, s.split(","))) for s in route_arg.split(";")]
else:
    zz, xx = np.nonzero(drivable)
    cells = np.stack([xx * CELL + x0, zz * CELL + z0], axis=1)
    mid = cells.mean(axis=0)
    axis = np.linalg.svd(cells - mid, full_matrices=False)[2][0]
    axis = axis if axis[0] > 0 else -axis
    a, b = np.percentile((cells - mid) @ axis, [3, 97])
    pts = [tuple(mid + axis * a), tuple(mid + axis * b)]

if route_arg:
    cells = []
    for a_, b_ in zip(pts[:-1], pts[1:]):
        leg = find_path(a_, b_)
        cells += leg if not cells else leg[1:]
    route = np.array(cells)
    for _ in range(40):
        route[1:-1] = (route[:-2] + 2 * route[1:-1] + route[2:]) / 4
    # Resample to 1 m steps.
    seg = np.hypot(*np.diff(route, axis=0).T)
    s_along = np.concatenate([[0], np.cumsum(seg)])
    even = np.arange(0, s_along[-1], 1.0)
    route = np.stack([np.interp(even, s_along, route[:, 0]), np.interp(even, s_along, route[:, 1])], axis=1)
else:
    (ax, az), (bx, bz) = pts
    n = max(2, int(np.hypot(bx - ax, bz - az)))
    route = np.array([(ax + (bx - ax) * t / n, az + (bz - az) * t / n) for t in range(n + 1)])

# Heights along the route: from the scan where it found floor, bridged elsewhere; a running median
# rejects places where floor detection latched onto the wrong layer, then the profile is smoothed.
on_floor = np.array([drivable[to_cell(x, z)] for x, z in route])
raw_h = np.array([smooth_h[to_cell(x, z)] for x, z in route])
idx = np.arange(len(route))
route_h = np.interp(idx, idx[on_floor], raw_h[on_floor]) if on_floor.any() else raw_h
route_h = np.array([np.median(route_h[max(0, i - 5):i + 6]) for i in idx])
for _ in range(40):
    route_h[1:-1] = (route_h[:-2] + 2 * route_h[1:-1] + route_h[2:]) / 4
length = float(np.hypot(*np.diff(route, axis=0).T).sum())

# Guarantee the route is passable: lay a smooth ribbon of ground along it. That opens pinch points
# the scan left (a planter, a parked scooter, a gap in the floor) and turns steps into ramps.
carved = 0
if route_arg:
    r = int(np.ceil(CORRIDOR / CELL))
    best = np.full((nz, nx), np.inf)
    for (x, z), h in zip(route, route_h):
        cz, cx = to_cell(x, z)
        for dz in range(-r, r + 1):
            for dx in range(-r, r + 1):
                jz, jx = cz + dz, cx + dx
                d = np.hypot(dz, dx) * CELL
                if 0 <= jz < nz and 0 <= jx < nx and d <= CORRIDOR and d < best[jz, jx]:
                    best[jz, jx] = d
                    carved += not drivable[jz, jx]
                    drivable[jz, jx] = True
                    ground[jz, jx] = h
                    smooth_h[jz, jx] = h

# Outside the drivable area, continue the nearest drivable ground so there are no cliffs or spikes
# right behind the rails.
filled, known = np.where(drivable, ground, 0.0), drivable.astype(float)
for _ in range(60):
    w = box(known, 1)
    grow = (known == 0) & (w > 0)
    if not grow.any():
        break
    filled = np.where(grow, box(filled * known, 1) / np.maximum(w, 1e-6), filled)
    known = np.where(grow, 1.0, known)
ground = np.where(known > 0, filled, ground)

# Guard rails: how far the ground stays clear to each side of the route, smoothed along it.
tangent = np.gradient(route, axis=0)
tangent /= np.maximum(np.linalg.norm(tangent, axis=1, keepdims=True), 1e-6)
normal = np.stack([-tangent[:, 1], tangent[:, 0]], axis=1)          # to the right of travel


def clearance(side):
    out = np.zeros(len(route))
    for i, ((x, z), n) in enumerate(zip(route, normal * side)):
        d = 0.0
        while d < RAIL_MAX:
            cz, cx = to_cell(x + n[0] * (d + 0.25), z + n[1] * (d + 0.25))
            if not (0 <= cz < nz and 0 <= cx < nx and drivable[cz, cx]):
                break
            d += 0.25
        out[i] = d
    out = np.maximum(out - RAIL_MARGIN, 2.0)
    tight = np.array([out[max(0, i - 2):i + 3].min() for i in range(len(out))])
    soft = tight.copy()
    for _ in range(8):
        soft[1:-1] = (soft[:-2] + 2 * soft[1:-1] + soft[2:]) / 4
    return np.minimum(soft, tight + 0.3)


widths = {1: clearance(1), -1: clearance(-1)}


def rail(side):
    pts = route + normal * side * widths[side][:, None]
    for _ in range(3):
        pts[1:-1] = (pts[:-2] + 2 * pts[1:-1] + pts[2:]) / 4
    # On the inside of a tight bend an offset line folds back on itself; drop the folded points.
    keep = [i for i, q in enumerate(pts)
            if np.hypot(*(route[max(0, i - 30):i + 31] - q).T).min() > 1.75]
    return [[round(float(pts[i][0]), 2), round(float(route_h[i]), 2), round(float(pts[i][1]), 2)] for i in keep]


# Between the rails the driving surface follows the route's height profile exactly, flat from
# side to side: steps, kerbs and stairs in the scan become smooth ramps.
for i, ((x, z), n, h) in enumerate(zip(route, normal, route_h)):
    for off in np.arange(-widths[-1][i] - 0.75, widths[1][i] + 0.76, 0.25):
        cz, cx = to_cell(x + n[0] * off, z + n[1] * off)
        if 0 <= cz < nz and 0 <= cx < nx:
            ground[cz, cx] = h

rails = [rail(1), rail(-1)]
steepest = float(np.max(np.abs(np.diff(route_h)) / np.maximum(np.hypot(*np.diff(route, axis=0).T), 1e-6)))

(out / "ground.bin").write_bytes(np.round(ground * 100).astype("<i2").tobytes())
(out / "ground.json").write_text(json.dumps({
    "cell": CELL, "nx": nx, "nz": nz, "originX": float(x0), "originZ": float(z0),
    "scale": SCALE, "length": round(length, 1),
    "route": [[round(float(x), 2), round(float(h), 2), round(float(z), 2)] for (x, z), h in zip(route, route_h)],
    "rails": rails,
}) + "\n")

S = 4
span = max(1e-6, np.ptp(smooth_h[drivable])) if drivable.any() else 1.0
shade = np.clip((smooth_h - smooth_h[drivable].min()) / span, 0, 1) if drivable.any() else smooth_h * 0
rgb = np.zeros((nz, nx, 3), np.uint8)
rgb[..., 1] = np.where(drivable, 90 + 150 * shade, 0)
rgb[..., 2] = np.where(drivable, 200 * (1 - shade), 0)
rgb[..., 0] = np.where(drivable, 0, np.clip(solid * 255 / max(density, 1), 0, 200))
im = Image.fromarray(rgb).resize((nx * S, nz * S), Image.NEAREST)
d = ImageDraw.Draw(im)
for gx in range(int(np.ceil(x0 / 10)) * 10, int(x1), 10):
    px = (gx - x0) / CELL * S
    d.line([(px, 0), (px, nz * S)], fill=(70, 70, 70))
    d.text((px + 2, 2), str(gx), fill=(255, 255, 255))
for gz in range(int(np.ceil(z0 / 10)) * 10, int(z1), 10):
    pz = (gz - z0) / CELL * S
    d.line([(0, pz), (nx * S, pz)], fill=(70, 70, 70))
    d.text((2, pz + 2), str(gz), fill=(255, 255, 255))
d.line([((x - x0) / CELL * S, (z - z0) / CELL * S) for x, z in route], fill=(255, 230, 0), width=2)
for r_ in rails:
    d.line([((x - x0) / CELL * S, (z - z0) / CELL * S) for x, _, z in r_], fill=(255, 255, 255), width=1)
im.save(out / "ground.png")
print(f"grid {nx}x{nz}, heights {smooth_h[drivable].min():.1f}..{smooth_h[drivable].max():.1f} m, "
      f"drivable {drivable.mean():.0%}, route {length:.0f} m, {int((~on_floor).sum())} route points bridged, "
      f"{carved} cells opened, steepest {steepest:.0%}")
