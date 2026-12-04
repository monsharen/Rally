import { BufferAttribute, BufferGeometry, Group, Mesh, MeshLambertMaterial, type Texture } from 'three';
import { Biome, biomeFrom, biomeValue } from './biome';
import { smooth, type Terrain } from './terrain';

/**
 * Terrain render mesh, split into chunks so three.js can frustum-cull it.
 * The road isn't separate geometry: the shader paints gravel, ruts, puddles and verge
 * from a per-vertex distance-to-centreline, so physics and visuals can never disagree.
 */
export function createTerrainMesh(terrain: Terrain, noise: Texture, seed: number): Group {
  const group = new Group();
  const chunkCells = 64;
  const cn = chunkCells + 1;
  const { n1, step, size, h, roadDist } = terrain;
  const half = size / 2;

  const index = new Uint16Array(chunkCells * chunkCells * 6);
  let k = 0;
  for (let z = 0; z < chunkCells; z++) {
    for (let x = 0; x < chunkCells; x++) {
      const a = z * cn + x;
      index.set([a, a + cn, a + 1, a + 1, a + cn, a + cn + 1], k);
      k += 6;
    }
  }
  const indexAttr = new BufferAttribute(index, 1);

  const material = new MeshLambertMaterial();
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uNoise = { value: noise };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 aGround;\nvarying vec3 vGround;\nvarying vec2 vXZ;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGround = aGround;\nvXZ = position.xz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D uNoise;\nvarying vec3 vGround;\nvarying vec2 vXZ;')
      .replace(
        '#include <map_fragment>',
        /* glsl */ `
        float d = vGround.x;            // metres from road centreline
        float canopy = vGround.y;       // 0 open sky .. 1 under closed canopy
        float grassy = vGround.z;       // 0 leaf litter .. 1 grass
        vec4 nFine = texture2D(uNoise, vXZ * 0.37);
        vec4 nMid = texture2D(uNoise, vXZ * 0.061);
        vec4 nWide = texture2D(uNoise, vXZ * 0.0113);

        // Gravel: pale stones over compacted dirt, darker where the wheels run.
        vec3 gravel = mix(vec3(0.30, 0.27, 0.235), vec3(0.50, 0.475, 0.44), smoothstep(0.35, 0.7, nFine.r));
        gravel *= 0.9 + 0.2 * nMid.g;
        float rut = smoothstep(0.52, 0.12, abs(d - 0.78 + (nWide.r - 0.5) * 0.5));
        vec3 mud = mix(vec3(0.17, 0.135, 0.105), vec3(0.24, 0.20, 0.16), nFine.g);
        vec3 road = mix(gravel, mud, rut * (0.45 + 0.5 * nMid.b));
        // Standing water in the ruts: just a flat reflection of the overcast sky.
        float puddle = rut * smoothstep(0.60, 0.66, nMid.r * 0.6 + nWide.g * 0.4);
        road = mix(road, vec3(0.50, 0.53, 0.55), puddle * 0.85);

        vec3 litter = mix(vec3(0.10, 0.085, 0.05), vec3(0.17, 0.15, 0.085), nFine.b);
        vec3 grass = mix(vec3(0.05, 0.08, 0.025), vec3(0.11, 0.15, 0.05), nMid.a) * (0.8 + 0.4 * nFine.a);
        vec3 ground = mix(litter, grass, clamp(grassy + (nMid.r - 0.5) * 0.6, 0.0, 1.0));

        float edge = smoothstep(1.75, 2.75, d + (nMid.g - 0.5) * 1.1 + (nFine.r - 0.5) * 0.3);
        vec3 col = mix(road, ground, edge);
        col *= 1.0 - canopy * (0.22 + 0.45 * smoothstep(2.0, 8.0, d));
        diffuseColor.rgb = col;
        `,
      );
  };

  for (let cz = 0; cz < terrain.cells / chunkCells; cz++) {
    for (let cx = 0; cx < terrain.cells / chunkCells; cx++) {
      const pos = new Float32Array(cn * cn * 3);
      const nor = new Float32Array(cn * cn * 3);
      const ground = new Float32Array(cn * cn * 3);
      let v = 0;
      for (let z = 0; z < cn; z++) {
        for (let x = 0; x < cn; x++) {
          const gx = cx * chunkCells + x;
          const gz = cz * chunkCells + z;
          const gi = gz * n1 + gx;
          const wx = gx * step - half;
          const wz = gz * step - half;
          pos[v] = wx;
          pos[v + 1] = h[gi];
          pos[v + 2] = wz;
          const hl = h[gz * n1 + Math.max(0, gx - 1)];
          const hr = h[gz * n1 + Math.min(n1 - 1, gx + 1)];
          const hd = h[Math.max(0, gz - 1) * n1 + gx];
          const hu = h[Math.min(n1 - 1, gz + 1) * n1 + gx];
          const nx = hl - hr;
          const nz = hd - hu;
          const ny = 2 * step;
          const l = Math.hypot(nx, ny, nz);
          nor[v] = nx / l;
          nor[v + 1] = ny / l;
          nor[v + 2] = nz / l;
          const bv = biomeValue(wx, wz, seed);
          const b = biomeFrom(bv);
          ground[v] = roadDist[gi];
          ground[v + 1] = b === Biome.Deciduous ? 1 : b === Biome.Pine ? 0.55 : 0.05;
          ground[v + 2] = smooth(0.4, 0.52, bv);
          v += 3;
        }
      }
      const geo = new BufferGeometry();
      geo.setAttribute('position', new BufferAttribute(pos, 3));
      geo.setAttribute('normal', new BufferAttribute(nor, 3));
      geo.setAttribute('aGround', new BufferAttribute(ground, 3));
      geo.setIndex(indexAttr);
      geo.computeBoundingSphere();
      group.add(new Mesh(geo, material));
    }
  }
  return group;
}
