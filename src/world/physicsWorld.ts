import RAPIER from '@dimforge/rapier3d-compat';
import type { Terrain } from './terrain';

export const PHYSICS_DT = 1 / 120;

export async function initPhysics(): Promise<void> {
  await RAPIER.init();
}

export function createPhysicsWorld(terrain: Terrain): RAPIER.World {
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = PHYSICS_DT;
  const ground = RAPIER.ColliderDesc.heightfield(terrain.cells, terrain.cells, terrain.toRapierHeights(), {
    x: terrain.size,
    y: 1,
    z: terrain.size,
  })
    .setFriction(0.6)
    .setRestitution(0);
  world.createCollider(ground);
  return world;
}

/** Static trunk colliders for trees close enough to the road to be hit. */
export function addTrunkColliders(world: RAPIER.World, trunks: Float32Array): void {
  for (let i = 0; i < trunks.length; i += 4) {
    const desc = RAPIER.ColliderDesc.cylinder(2.5, trunks[i + 3])
      .setTranslation(trunks[i], trunks[i + 1] + 2.5, trunks[i + 2])
      .setFriction(0.5);
    world.createCollider(desc);
  }
}
