import { CatmullRomCurve3, Vector3 } from 'three';
import { makeRng } from '../core/rng';

/** Closed stage centreline, resampled at ~1 m spacing. */
export interface Track {
  n: number;
  x: Float32Array;
  z: Float32Array;
  /** Road surface height per sample (filled in by the terrain). */
  y: Float32Array;
  /** Unit tangent (XZ). */
  tx: Float32Array;
  tz: Float32Array;
  length: number;
  halfWidth: number;
}

export function createTrack(seed: number): Track {
  const rng = makeRng(seed);
  const count = 16;
  const pts: Vector3[] = [];
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2 + (rng() - 0.5) * 0.16;
    const r = 310 + (rng() - 0.5) * 170;
    pts.push(new Vector3(Math.cos(a) * r, 0, Math.sin(a) * r));
  }
  const curve = new CatmullRomCurve3(pts, true, 'centripetal');
  const length = curve.getLength();
  const n = Math.round(length);
  const sp = curve.getSpacedPoints(n);
  const t: Track = {
    n,
    x: new Float32Array(n),
    z: new Float32Array(n),
    y: new Float32Array(n),
    tx: new Float32Array(n),
    tz: new Float32Array(n),
    length,
    halfWidth: 2.2,
  };
  for (let i = 0; i < n; i++) {
    t.x[i] = sp[i].x;
    t.z[i] = sp[i].z;
  }
  for (let i = 0; i < n; i++) {
    const a = (i + n - 1) % n;
    const b = (i + 1) % n;
    const dx = t.x[b] - t.x[a];
    const dz = t.z[b] - t.z[a];
    const l = Math.hypot(dx, dz) || 1;
    t.tx[i] = dx / l;
    t.tz[i] = dz / l;
  }
  return t;
}
