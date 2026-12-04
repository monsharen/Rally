import { BufferAttribute, BufferGeometry, DoubleSide, Group, Mesh, MeshLambertMaterial, type Texture, type Vector3 } from 'three';
import { makeRng } from '../core/rng';
import { Biome, biomeFrom, biomeValue } from './biome';
import type { Terrain } from './terrain';
import { ATLAS_TILES, tileUV } from './textures';
import type { Track } from './track';

/**
 * Roadside vegetation.
 *
 * Performance approach (the forest is by far the heaviest thing on screen):
 *  - Only the first few metres beside the road are 3D. Everything behind is photographic
 *    (see photoWalls.ts); the 3D rows hide the walls' bases and give true parallax up close.
 *  - Static batching: each ~40 m of road is baked into two meshes (alpha-tested cards, trunks),
 *    so a whole forest section costs two draw calls and no per-instance CPU work.
 *  - Distance + frustum culling per chunk; fog hides the cut-off.
 *  - Alpha test (+ alpha-to-coverage under MSAA) instead of blending: no sorting, depth writes on.
 *  - No shadow maps: overcast light, with occlusion baked into vertex colours.
 *  - Cards are lit with an up-facing normal so they take soft sky light from either side.
 */

const CHUNK_SAMPLES = 40;
const VIEW_DISTANCE = 330;

class Batch {
  pos: number[] = [];
  col: number[] = [];
  uv: number[] = [];
  sway: number[] = [];
  idx: number[] = [];
  get count() {
    return this.pos.length / 3;
  }
}

export interface Forest {
  group: Group;
  /** x, y, z, radius for each trunk close enough to the road to collide with. */
  trunks: Float32Array;
  update(camera: Vector3, time: number): void;
  stats: { cards: number; trunks: number; chunks: number };
}

export function createForest(track: Track, terrain: Terrain, atlas: Texture, bark: Texture, seed: number, exclude: (x: number, z: number) => boolean = () => false): Forest {
  const rng = makeRng(seed * 31 + 5);
  const rand = (a: number, b: number) => a + rng() * (b - a);
  const group = new Group();
  const colliders: number[] = [];
  const uTime = { value: 0 };
  let cardCount = 0;
  let trunkCount = 0;

  const leafMat = new MeshLambertMaterial({ color: 0x7d807a, map: atlas, alphaTest: 0.45, side: DoubleSide, vertexColors: true, alphaToCoverage: true });
  leafMat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aSway;\nuniform float uTime;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        transformed.x += aSway * sin(uTime * 1.6 + position.x * 0.31 + position.z * 0.23) * 0.07;
        transformed.z += aSway * cos(uTime * 1.2 + position.z * 0.27 + position.y * 0.4) * 0.06;`,
      );
    // Keep the up-facing normal for both faces (three flips it for back faces by default).
    // Also boost alpha so cards keep their coverage as mipmaps average it away with distance.
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal = normalize(vNormal);')
      .replace('#include <alphatest_fragment>', 'diffuseColor.a = min(1.0, diffuseColor.a * 1.5);\n#include <alphatest_fragment>');
  };
  const trunkMat = new MeshLambertMaterial({ map: bark, vertexColors: true });

  const card = (
    b: Batch, x: number, y: number, z: number, w: number, h: number,
    yaw: number, tilt: number, tile: number, light: number, sway: number, anchored: boolean,
  ) => {
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);
    const ux = Math.sin(tilt) * Math.sin(yaw);
    const uy = Math.cos(tilt);
    const uz = Math.sin(tilt) * Math.cos(yaw);
    const y0 = anchored ? 0 : -h / 2;
    const y1 = anchored ? h : h / 2;
    const [u0, v0, u1, v1] = tileUV(tile);
    const base = b.count;
    const corners: [number, number, number, number][] = [[-w / 2, y0, u0, v0], [w / 2, y0, u1, v0], [w / 2, y1, u1, v1], [-w / 2, y1, u0, v1]];
    for (const [cx, cy, u, v] of corners) {
      b.pos.push(x + rx * cx + ux * cy, y + uy * cy, z + rz * cx + uz * cy);
      const l = light * (cy === y0 ? 0.8 : 1);
      b.col.push(l, l, l);
      b.uv.push(u, v);
      b.sway.push(anchored ? (cy === y0 ? 0 : sway) : sway);
    }
    b.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    cardCount++;
  };

  const trunk = (b: Batch, x: number, y: number, z: number, height: number, radius: number, color: [number, number, number]) => {
    const seg = 6;
    const base = b.count;
    const leanX = rand(-0.03, 0.03) * height;
    const leanZ = rand(-0.03, 0.03) * height;
    const uOff = rng();
    for (let ring = 0; ring < 2; ring++) {
      const r = ring === 0 ? radius * 1.15 : radius * 0.45;
      const yy = ring === 0 ? y - 0.6 : y + height;
      const shade = ring === 0 ? 0.6 : 1;
      for (let s = 0; s <= seg; s++) {
        const a = (s / seg) * Math.PI * 2;
        b.pos.push(x + Math.cos(a) * r + ring * leanX, yy, z + Math.sin(a) * r + ring * leanZ);
        b.sway.push(Math.cos(a), 0.15, Math.sin(a)); // reused as the normal for trunks
        b.col.push(color[0] * shade, color[1] * shade, color[2] * shade);
        b.uv.push(uOff + (s / seg) * Math.max(1, Math.round(radius * 6)), (ring * height) / 2.4);
      }
    }
    for (let s = 0; s < seg; s++) {
      const a = base + s;
      const c = base + seg + 1 + s;
      b.idx.push(a, c, a + 1, a + 1, c, c + 1);
    }
    trunkCount++;
  };


  /** A clump of tall weeds / low shrub: a few crossed photo cut-outs rooted in the ground. */
  const bush = (b: Batch, x: number, z: number, scale: number, dim: number) => {
    const y = terrain.heightAt(x, z);
    const n = 2 + Math.floor(rng() * 2);
    for (let i = 0; i < n; i++) {
      const w = rand(2.2, 3.4) * scale;
      card(b, x + rand(-0.5, 0.5), y - 0.15, z + rand(-0.5, 0.5), w, w * rand(0.85, 1.15), rng() * Math.PI, rand(-0.1, 0.1), ATLAS_TILES.grass, dim * rand(0.6, 0.9), 0.5, true);
    }
  };

  const deciduous = (tb: Batch, x: number, z: number, lateral: number) => {
    const y = terrain.heightAt(x, z);
    const H = rand(9, 17);
    const radius = rand(0.1, 0.27);
    const birch = rng() < 0.25;
    trunk(tb, x, y, z, H, radius, birch ? [1.5, 1.5, 1.45] : [0.75 + rng() * 0.3, 0.75, 0.7]);
    if (lateral < 14) colliders.push(x, y, z, radius);
  };

  const pine = (tb: Batch, x: number, z: number, lateral: number) => {
    const y = terrain.heightAt(x, z);
    const H = rand(15, 24);
    const radius = rand(0.14, 0.3);
    trunk(tb, x, y, z, H, radius, [0.95 + rng() * 0.3, 0.8, 0.7]);
    if (lateral < 14) colliders.push(x, y, z, radius);
  };

  const grass = (b: Batch, x: number, z: number, tall: number) => {
    const y = terrain.heightAt(x, z);
    const w = rand(1.5, 2.4);
    card(b, x, y - 0.12, z, w, w * rand(0.8, 1.1) * Math.min(tall, 1.3), rng() * Math.PI, rand(-0.12, 0.12), ATLAS_TILES.grass, rand(0.7, 1), 0.4, true);
  };

  const chunks: { cx: number; cz: number; meshes: Mesh[] }[] = [];
  const chunkCount = Math.ceil(track.n / CHUNK_SAMPLES);

  for (let c = 0; c < chunkCount; c++) {
    const lb = new Batch();
    const tb = new Batch();
    const start = c * CHUNK_SAMPLES;
    const end = Math.min(track.n, start + CHUNK_SAMPLES);
    for (let i = start; i < end; i++) {
      const px = track.x[i];
      const pz = track.z[i];
      for (const side of [-1, 1]) {
        const nx = -track.tz[i] * side;
        const nz = track.tx[i] * side;
        // Scatter `perMetre` plants in a lateral band; reject any that land too close to (any part of) the road.
        const scatter = (perMetre: number, lat0: number, lat1: number, bias: number, minRoad: number, place: (x: number, z: number, lateral: number) => void) => {
          let n = Math.floor(perMetre) + (rng() < perMetre % 1 ? 1 : 0);
          while (n-- > 0) {
            const lateral = lat0 + (lat1 - lat0) * Math.pow(rng(), bias);
            const along = rand(-0.5, 0.5);
            const x = px + nx * lateral + track.tx[i] * along;
            const z = pz + nz * lateral + track.tz[i] * along;
            if (terrain.roadDistAt(x, z) < minRoad || exclude(x, z)) continue;
            place(x, z, lateral);
          }
        };
        const biome = biomeFrom(biomeValue(px + nx * 8, pz + nz * 8, seed) + rand(-0.04, 0.04));
        if (biome === Biome.Deciduous) {
          scatter(0.14, 4.2, 5.4, 1, 4.0, (x, z, l) => deciduous(tb, x, z, l));
          scatter(0.35, 3.6, 5.4, 1, 3.3, (x, z) => bush(lb, x, z, rand(0.8, 1.2), 0.8));
          scatter(1.3, 2.6, 5.4, 1, 2.5, (x, z) => grass(lb, x, z, 1));
        } else if (biome === Biome.Pine) {
          scatter(0.1, 5, 8.6, 1, 4.6, (x, z, l) => pine(tb, x, z, l));
          scatter(0.12, 3.8, 8.6, 1, 3.4, (x, z) => bush(lb, x, z, rand(0.6, 1), 0.85));
          scatter(1.6, 2.6, 8.6, 1.3, 2.5, (x, z) => grass(lb, x, z, 1));
        } else {
          scatter(0.035, 5, 30, 1, 4.2, (x, z, l) => deciduous(tb, x, z, l));
          scatter(0.1, 3.8, 20, 1, 3.4, (x, z) => bush(lb, x, z, rand(0.6, 1.1), 0.9));
          scatter(2, 2.6, 13, 1.5, 2.5, (x, z) => grass(lb, x, z, 1));
        }
      }
    }

    const meshes: Mesh[] = [];
    if (lb.count > 0) {
      const geo = new BufferGeometry();
      geo.setAttribute('position', new BufferAttribute(new Float32Array(lb.pos), 3));
      geo.setAttribute('color', new BufferAttribute(new Float32Array(lb.col), 3));
      geo.setAttribute('uv', new BufferAttribute(new Float32Array(lb.uv), 2));
      geo.setAttribute('aSway', new BufferAttribute(new Float32Array(lb.sway), 1));
      const normals = new Float32Array(lb.pos.length);
      for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
      geo.setAttribute('normal', new BufferAttribute(normals, 3));
      geo.setIndex(new BufferAttribute(new Uint32Array(lb.idx), 1));
      geo.computeBoundingSphere();
      meshes.push(new Mesh(geo, leafMat));
    }
    if (tb.count > 0) {
      const geo = new BufferGeometry();
      geo.setAttribute('position', new BufferAttribute(new Float32Array(tb.pos), 3));
      geo.setAttribute('color', new BufferAttribute(new Float32Array(tb.col), 3));
      geo.setAttribute('normal', new BufferAttribute(new Float32Array(tb.sway), 3));
      geo.setAttribute('uv', new BufferAttribute(new Float32Array(tb.uv), 2));
      geo.setIndex(new BufferAttribute(new Uint32Array(tb.idx), 1));
      geo.computeBoundingSphere();
      meshes.push(new Mesh(geo, trunkMat));
    }
    const mid = Math.min(track.n - 1, start + CHUNK_SAMPLES / 2);
    for (const m of meshes) group.add(m);
    chunks.push({ cx: track.x[mid], cz: track.z[mid], meshes });
  }

  return {
    group,
    trunks: new Float32Array(colliders),
    stats: { cards: cardCount, trunks: trunkCount, chunks: chunks.length },
    update(camera, time) {
      uTime.value = time;
      for (const c of chunks) {
        const visible = Math.hypot(c.cx - camera.x, c.cz - camera.z) < VIEW_DISTANCE;
        for (const m of c.meshes) m.visible = visible;
      }
    },
  };
}
