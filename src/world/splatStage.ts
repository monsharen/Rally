import { PackedSplats, SparkRenderer, SplatMesh } from '@sparkjsdev/spark';
import { Color, Matrix4, Quaternion, Vector3, type Scene, type WebGLRenderer } from 'three';
import { Biome, biomeFrom, biomeValue } from './biome';
import type { Terrain } from './terrain';
import type { Track } from './track';

/**
 * Gaussian-splat scenery.
 *
 * Two sources, same renderer:
 *
 *  1. A captured scene. Put a trained splat file (.spz / .ply / .splat / .ksplat) in public/splats
 *     with a manifest public/splats/stage.json:
 *       { "url": "road.spz", "trackIndex": 1200, "position": [0, 0, 0], "rotation": [0, 0, 0], "scale": 1 }
 *     It is placed at that point on the stage (offsets in metres / radians, relative to the road
 *     there: +X right, +Y up, -Z along the direction of travel).
 *
 *  2. Without a capture: a "panorama bubble". One real 360 photo of a forest track is turned into
 *     splats by pushing every pixel out along its ray until it hits a simple model of the place -
 *     our own terrain underfoot, hedges either side, canopy overhead. From the capture point it
 *     is the photograph; it holds up for a few metres around it and degrades beyond, because the
 *     depth is a guess rather than a reconstruction.
 */

/** Half-length of road the splat scene covers; other scenery is cleared inside it. */
export const SPLAT_RANGE = 34;

/** Photo ground sits this far above the terrain mesh so the mesh never pokes through it. */
const GROUND_LIFT = 0.14;

const PANO = { file: 'photo/pano_lush_dirt_path.jpg', forward: 0.585, cameraHeight: 1.5, hedge: 4.6, canopy: 15 };

export interface SplatStage {
  /** Track sample at the centre of the splat scene. */
  index: number;
  /** True for world positions the splat scene covers. */
  covers(x: number, z: number): boolean;
  load(renderer: WebGLRenderer, scene: Scene, resolution: number): Promise<number>;
}

/** Straightest, flattest stretch of broadleaf forest: where a straight photographed track fits best. */
function findSpot(track: Track, seed: number): number {
  let best = 0;
  let bestCost = Infinity;
  const r = SPLAT_RANGE;
  for (let i = 0; i < track.n; i += 5) {
    const a = (i - r + track.n) % track.n;
    const b = (i + r) % track.n;
    if (biomeFrom(biomeValue(track.x[i], track.z[i], seed)) !== Biome.Deciduous) continue;
    if (biomeFrom(biomeValue(track.x[a], track.z[a], seed)) !== Biome.Deciduous) continue;
    if (biomeFrom(biomeValue(track.x[b], track.z[b], seed)) !== Biome.Deciduous) continue;
    const bend = 1 - (track.tx[a] * track.tx[b] + track.tz[a] * track.tz[b]);
    const cost = bend * 40 + Math.abs(track.y[a] - track.y[i]) + Math.abs(track.y[b] - track.y[i]);
    if (cost < bestCost) {
      bestCost = cost;
      best = i;
    }
  }
  return best;
}

export function createSplatStage(track: Track, terrain: Terrain, seed: number): SplatStage {
  const index = findSpot(track, seed);
  const ox = track.x[index];
  const oz = track.z[index];
  const fx = track.tx[index];
  const fz = track.tz[index];
  const rx = -fz; // right of the direction of travel
  const rz = fx;
  const eyeY = track.y[index] + PANO.cameraHeight;

  const covers = (x: number, z: number) => {
    const dx = x - ox;
    const dz = z - oz;
    return Math.abs(dx * fx + dz * fz) < SPLAT_RANGE + 6 && Math.abs(dx * rx + dz * rz) < 45;
  };

  const load = async (renderer: WebGLRenderer, scene: Scene, resolution: number): Promise<number> => {
    scene.add(new SparkRenderer({ renderer }));
    const base = import.meta.env.BASE_URL;

    const manifest = await fetch(`${base}splats/stage.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (manifest?.url) {
      const mesh = new SplatMesh({ url: `${base}splats/${manifest.url}` });
      await mesh.initialized;
      const i = manifest.trackIndex ?? index;
      const [px, py, pz] = manifest.position ?? [0, 0, 0];
      const [ax, ay, az] = manifest.rotation ?? [0, 0, 0];
      const tx = track.tx[i];
      const tz = track.tz[i];
      mesh.position.set(track.x[i] - tz * px - tx * pz, track.y[i] + py, track.z[i] + tx * px - tz * pz);
      mesh.rotation.set(ax, Math.atan2(-tx, -tz) + ay, az, 'YXZ');
      mesh.scale.setScalar(manifest.scale ?? 1);
      scene.add(mesh);
      return mesh.packedSplats?.numSplats ?? 0;
    }

    // --- Panorama bubble.
    const img = new Image();
    img.src = base + PANO.file;
    await img.decode();
    const W = resolution;
    const H = resolution / 2;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(img, 0, 0, W, H);
    const px = ctx.getImageData(0, 0, W, H).data;

    const packed = new PackedSplats({ maxSplats: W * H });
    const center = new Vector3();
    const scales = new Vector3();
    const quat = new Quaternion();
    const normal = new Vector3();
    const ray = new Vector3();
    const along = new Vector3();
    const across = new Vector3();
    const basis = new Matrix4();
    const color = new Color();
    const pixelAngle = (Math.PI * 2) / W;
    let seedState = 12345;
    const rand = () => ((seedState = (Math.imul(seedState, 1664525) + 1013904223) >>> 0) / 4294967296);

    for (let y = Math.floor(H * 0.06); y < H * 0.86; y++) {
      const el = (0.5 - (y + 0.5) / H) * Math.PI;
      const ce = Math.cos(el);
      const se = Math.sin(el);
      for (let x = 0; x < W; x++) {
        // An equirectangular image over-samples towards the poles; thin it out there.
        if (rand() > ce) continue;
        const k = (y * W + x) * 4;
        const r = px[k] / 255;
        const g = px[k + 1] / 255;
        const b = px[k + 2] / 255;
        const lo = Math.min(r, g, b);
        const hi = Math.max(r, g, b);
        if (lo > 0.72 && (hi - lo) / hi < 0.22) continue; // sky: leave it to the game's own sky

        const az = ((x + 0.5) / W - PANO.forward) * Math.PI * 2;
        const dR = Math.sin(az) * ce; // right
        const dF = Math.cos(az) * ce; // along the road
        // Proxy geometry: hedges either side, canopy overhead, and a far cap down the road.
        // Track which surface the ray lands on (its normal, in road space: right / up / forward).
        const tHedge = PANO.hedge / Math.max(Math.abs(dR), 1e-4);
        const tCap = SPLAT_RANGE / Math.max(Math.abs(dF), 1e-4);
        let t = Math.min(tHedge, tCap);
        let nR = tHedge < tCap ? 1 : 0;
        let nU = 0;
        let nF = tHedge < tCap ? 0 : 1;
        if (se > 0 && PANO.canopy / se < t) {
          t = PANO.canopy / se;
          nR = 0; nU = 1; nF = 0;
        }
        const wxDir = rx * dR + fx * dF;
        const wzDir = rz * dR + fz * dF;
        if (se < 0) {
          // The ground is our own terrain: march the ray until it lands on it.
          let prev = 0;
          let step = 0.6;
          for (let s = 0.8; s < t; s += step) {
            const gap = eyeY + se * s - terrain.heightAt(ox + wxDir * s, oz + wzDir * s) - GROUND_LIFT;
            if (gap <= 0) {
              const prevGap = eyeY + se * prev - terrain.heightAt(ox + wxDir * prev, oz + wzDir * prev) - GROUND_LIFT;
              t = prev + ((s - prev) * prevGap) / (prevGap - gap);
              nR = 0; nU = 1; nF = 0;
              break;
            }
            prev = s;
            step *= 1.12;
          }
        }
        center.set(wxDir * t, PANO.cameraHeight + se * t, wzDir * t);

        // Each splat is a thin disc lying on that surface, stretched to cover the patch its pixel
        // sees. Seen from elsewhere the photo then stays continuous instead of breaking into dots.
        normal.set(rx * nR + fx * nF, nU, rz * nR + fz * nF);
        ray.set(wxDir, se, wzDir);
        const cosInc = Math.abs(ray.dot(normal));
        along.copy(ray).addScaledVector(normal, -ray.dot(normal));
        if (along.lengthSq() < 1e-6) along.set(normal.y, normal.z, normal.x).cross(normal);
        along.normalize();
        across.crossVectors(along, normal);
        quat.setFromRotationMatrix(basis.makeBasis(along, normal, across));
        const size = t * pixelAngle * 1.05;
        scales.set(size / Math.max(cosInc, 0.07), size * 0.25, size);
        // Stored linear with the same exposure trim as the photo walls, to pass through tone mapping.
        color.setRGB(r, g, b).convertSRGBToLinear().multiplyScalar(1.25);
        packed.pushSplat(center, scales, quat, 1, color);
      }
    }

    const mesh = new SplatMesh({ packedSplats: packed });
    mesh.position.set(ox, track.y[index], oz);
    await mesh.initialized;
    scene.add(mesh);
    return packed.numSplats;
  };

  return { index, covers, load };
}
