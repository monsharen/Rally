import { valueNoise } from '../core/rng';
import type { Track } from './track';

/**
 * Heightmap terrain with the stage road carved into it. Pure data (no rendering),
 * shared by physics, vegetation placement and the terrain mesh.
 */
export class Terrain {
  static readonly MAX_DIST = 60;
  readonly size = 1024;
  readonly cells = 512;
  readonly step = this.size / this.cells;
  readonly n1 = this.cells + 1;
  /** Heights, indexed [iz * n1 + ix]. */
  readonly h = new Float32Array(this.n1 * this.n1);
  /** Distance to road centreline in metres (capped). */
  readonly roadDist = new Float32Array(this.n1 * this.n1).fill(Terrain.MAX_DIST);

  constructor(track: Track, seed: number) {
    const { n1, step, size } = this;
    const half = size / 2;
    const base = (x: number, z: number) =>
      16 * valueNoise(x / 190, z / 190, seed) + 5 * valueNoise(x / 61, z / 61, seed + 1);
    const detail = (x: number, z: number) =>
      1.4 * valueNoise(x / 17, z / 17, seed + 2) + 0.35 * valueNoise(x / 4.3, z / 4.3, seed + 3);

    // Road profile: low-passed terrain along the centreline, so the road rolls with the land.
    const raw = new Float32Array(track.n);
    for (let i = 0; i < track.n; i++) raw[i] = base(track.x[i], track.z[i]);
    const win = 14;
    for (let i = 0; i < track.n; i++) {
      let s = 0;
      for (let k = -win; k <= win; k++) s += raw[(i + k + track.n) % track.n];
      track.y[i] = s / (2 * win + 1);
    }

    // Stamp nearest-centreline distance and road height into the grid.
    const roadH = new Float32Array(n1 * n1);
    const R = 22;
    const rc = Math.ceil(R / step);
    for (let i = 0; i < track.n; i++) {
      const cx = Math.round((track.x[i] + half) / step);
      const cz = Math.round((track.z[i] + half) / step);
      for (let jz = Math.max(0, cz - rc); jz <= Math.min(n1 - 1, cz + rc); jz++) {
        for (let jx = Math.max(0, cx - rc); jx <= Math.min(n1 - 1, cx + rc); jx++) {
          const d = Math.hypot(jx * step - half - track.x[i], jz * step - half - track.z[i]);
          const idx = jz * n1 + jx;
          if (d < this.roadDist[idx]) {
            this.roadDist[idx] = d;
            roadH[idx] = track.y[i];
          }
        }
      }
    }

    for (let jz = 0; jz < n1; jz++) {
      for (let jx = 0; jx < n1; jx++) {
        const idx = jz * n1 + jx;
        const x = jx * step - half;
        const z = jz * step - half;
        const natural = base(x, z) + detail(x, z);
        const d = this.roadDist[idx];
        if (d >= R) {
          this.h[idx] = natural;
          continue;
        }
        // Flat road bed, a low bank beside it, then blend into natural ground.
        const blend = smooth(4.5, R, d);
        const bank = 0.22 * smooth(2.4, 7, d) * (1 - smooth(9, 16, d));
        const crown = -0.05 * smooth(0, 2.4, d);
        this.h[idx] = roadH[idx] + crown + bank + (natural - roadH[idx]) * blend;
      }
    }
  }

  private sample(arr: Float32Array, x: number, z: number): number {
    const half = this.size / 2;
    const fx = Math.min(this.cells - 1e-4, Math.max(0, (x + half) / this.step));
    const fz = Math.min(this.cells - 1e-4, Math.max(0, (z + half) / this.step));
    const ix = Math.floor(fx);
    const iz = Math.floor(fz);
    const u = fx - ix;
    const v = fz - iz;
    const i = iz * this.n1 + ix;
    const a = arr[i];
    const b = arr[i + 1];
    const c = arr[i + this.n1];
    const d = arr[i + this.n1 + 1];
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }

  heightAt(x: number, z: number): number {
    return this.sample(this.h, x, z);
  }

  roadDistAt(x: number, z: number): number {
    return this.sample(this.roadDist, x, z);
  }

  /** Heights in the layout Rapier's heightfield collider expects (x-major). */
  toRapierHeights(): Float32Array {
    const { n1 } = this;
    const out = new Float32Array(n1 * n1);
    for (let jz = 0; jz < n1; jz++) for (let jx = 0; jx < n1; jx++) out[jx * n1 + jz] = this.h[jz * n1 + jx];
    return out;
  }
}

export function smooth(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
