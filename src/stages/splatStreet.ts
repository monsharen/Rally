import RAPIER from '@dimforge/rapier3d-compat';
import { SparkRenderer, SplatMesh } from '@sparkjsdev/spark';
import { Color } from 'three';
import { PHYSICS_DT } from '../world/physicsWorld';
import { HeightGrid } from '../world/heightGrid';
import { yawFromDirection, type Stage, type StageOptions } from './stage';

/**
 * A captured Gaussian-splat scene you can drive through.
 *
 * Scenery is the splat scan itself (several .sog chunks at one level of detail). There is no
 * render mesh at all: the physics ground and its walls come from ground.bin, which
 * tools/build_splat_stage.py derives from the same splats - the scanned floor is drivable,
 * anything standing on it (bollards, boats, walls) or not scanned (the sea) is blocked.
 */

const SCENES: Record<string, { dir: string; lods: Record<string, string[]>; env: string; credit: string }> = {
  hvar: {
    dir: 'splats/hvar/',
    lods: { '2': ['2_0', '2_1', '2_2', '2_3'], '3': ['3_0', '3_1'] },
    env: 'env',
    credit: 'Scan: “Port of Hvar, Croatia” by Paolo Tosolini (CC BY 4.0), via SuperSplat',
  },
};

interface GroundInfo {
  cell: number;
  nx: number;
  nz: number;
  originX: number;
  originZ: number;
  groundY: number;
  start: [number, number];
  end: [number, number];
}

export async function createSplatStreetStage(name: string, opts: StageOptions): Promise<Stage> {
  const sceneDef = SCENES[name];
  const base = import.meta.env.BASE_URL + sceneDef.dir;
  const info: GroundInfo = await (await fetch(`${base}ground.json`)).json();
  const raw = new Int16Array(await (await fetch(`${base}ground.bin`)).arrayBuffer());
  const grid = new HeightGrid(info.nx, info.nz, info.cell, info.originX, info.originZ, Float32Array.from(raw, (v) => v / 100));

  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = PHYSICS_DT;
  grid.addCollider(world);

  // The drive line: straight down the middle of the scanned ground.
  const [sx, sz] = info.start;
  const [ex, ez] = info.end;
  const length = Math.hypot(ex - sx, ez - sz);
  const dx = (ex - sx) / length;
  const dz = (ez - sz) / length;
  const yaw = yawFromDirection(dx, dz);
  const along = (x: number, z: number) => (x - sx) * dx + (z - sz) * dz;
  const poseAt = (t: number) => {
    const s = Math.min(length - 8, Math.max(4, t));
    const x = sx + dx * s;
    const z = sz + dz * s;
    return { x, y: info.groundY + 0.7, z, yaw };
  };

  const lod = opts.params.get('lod') ?? (opts.touch ? '3' : '2');
  const chunks = sceneDef.lods[lod] ?? sceneDef.lods['3'];

  return {
    world,
    // Stone paving: more grip than gravel, little rolling drag.
    surfaceAt: () => ({ mu: 1.0, rolling: 0.014 }),
    heightAt: (x, z) => grid.heightAt(x, z),
    spawn: () => poseAt(6),
    respawn: (x, z) => poseAt(along(x, z)),
    aim(x, z, lookahead) {
      const t = along(x, z) + lookahead;
      return t > length - 10 ? null : { x: sx + dx * t, z: sz + dz * t };
    },
    async load(renderer, scene) {
      scene.add(new SparkRenderer({ renderer }));
      await Promise.all(
        [...chunks, sceneDef.env].map(async (chunk) => {
          const mesh = new SplatMesh({ url: `${base}${chunk}.sog` });
          // SuperSplat scenes are stored Y-down; turn them the right way up.
          mesh.quaternion.set(0, 0, 1, 0);
          await mesh.initialized;
          scene.add(mesh);
        }),
      );
    },
    update() {},
    look: {
      background: new Color(0.62, 0.74, 0.9),
      fog: null,
      displayReferred: true,
      credit: sceneDef.credit,
    },
  };
}
