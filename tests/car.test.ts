import RAPIER from '@dimforge/rapier3d-compat';
import { beforeAll, describe, expect, it } from 'vitest';
import { Car } from '../src/vehicle/car';
import { createPhysicsWorld, initPhysics, PHYSICS_DT } from '../src/world/physicsWorld';
import { HeightGrid } from '../src/world/heightGrid';
import { Terrain } from '../src/world/terrain';
import { createTrack } from '../src/world/track';

const track = createTrack(7);
const terrain = new Terrain(track, 7);
const idle = { steer: 0, throttle: 0, brake: 0, handbrake: 0 };

function spawn() {
  const world = createPhysicsWorld(terrain);
  const car = new Car(world);
  car.reset(track.x[0], track.y[0] + 0.7, track.z[0], Math.atan2(-track.tx[0], -track.tz[0]));
  return { world, car };
}

describe('stage + car physics', () => {
  beforeAll(initPhysics);

  it('heightfield collider matches the terrain data', () => {
    const world = createPhysicsWorld(terrain);
    world.step();
    for (const [x, z] of [[track.x[0], track.z[0]], [100, -220], [-303, 41], [12, 377]]) {
      const hit = world.castRay(new RAPIER.Ray({ x, y: 200, z }, { x: 0, y: -1, z: 0 }), 400, true);
      expect(hit).not.toBeNull();
      expect(200 - hit!.timeOfImpact).toBeCloseTo(terrain.heightAt(x, z), 0);
    }
  });

  it('non-square height grid collider matches its data', () => {
    const nx = 31;
    const nz = 13;
    const h = new Float32Array(nx * nz);
    for (let iz = 0; iz < nz; iz++) for (let ix = 0; ix < nx; ix++) h[iz * nx + ix] = ix * 0.3 + iz * iz * 0.05;
    const grid = new HeightGrid(nx, nz, 0.5, -40, 7, h);
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    grid.addCollider(world);
    world.step();
    for (const [x, z] of [[-39, 7.5], [-30.25, 10.1], [-26, 12.9]]) {
      const hit = world.castRay(new RAPIER.Ray({ x, y: 100, z }, { x: 0, y: -1, z: 0 }), 200, true);
      expect(hit).not.toBeNull();
      expect(100 - hit!.timeOfImpact).toBeCloseTo(grid.heightAt(x, z), 1);
    }
  });

  it('road bed is flat across its width', () => {
    for (let i = 0; i < track.n; i += 97) {
      const nx = -track.tz[i];
      const nz = track.tx[i];
      const l = terrain.heightAt(track.x[i] + nx * 1.5, track.z[i] + nz * 1.5);
      const r = terrain.heightAt(track.x[i] - nx * 1.5, track.z[i] - nz * 1.5);
      expect(Math.abs(l - r)).toBeLessThan(0.25);
    }
  });

  it('car settles on its suspension and stays put', () => {
    const { world, car } = spawn();
    for (let i = 0; i < 360; i++) {
      car.step(PHYSICS_DT, { ...idle, handbrake: 1 });
      world.step();
    }
    const p = car.body.translation();
    const ride = p.y - terrain.heightAt(p.x, p.z);
    expect(ride).toBeGreaterThan(0.38);
    expect(ride).toBeLessThan(0.6);
    expect(Math.abs(car.speed)).toBeLessThan(0.3);
    expect(car.wheels.every((w) => w.grounded)).toBe(true);
  });

  it('accelerates, shifts up and brakes', () => {
    const { world, car } = spawn();
    let maxSpeed = 0;
    for (let i = 0; i < 120 * 5; i++) {
      // Follow the road with a simple look-ahead steer so we stay on the stage.
      const p = car.body.translation();
      let best = 0;
      let bd = Infinity;
      for (let k = 0; k < track.n; k++) {
        const d = (track.x[k] - p.x) ** 2 + (track.z[k] - p.z) ** 2;
        if (d < bd) { bd = d; best = k; }
      }
      const a = (best + 12) % track.n;
      const r = car.body.rotation();
      const yaw = Math.atan2(2 * (r.w * r.y + r.x * r.z), 1 - 2 * (r.y * r.y + r.x * r.x));
      const want = Math.atan2(-(track.x[a] - p.x), -(track.z[a] - p.z));
      let err = want - yaw;
      while (err > Math.PI) err -= 2 * Math.PI;
      while (err < -Math.PI) err += 2 * Math.PI;
      car.step(PHYSICS_DT, { steer: Math.max(-1, Math.min(1, -err * 2)), throttle: 1, brake: 0, handbrake: 0 });
      world.step();
      maxSpeed = Math.max(maxSpeed, car.speed);
    }
    expect(maxSpeed).toBeGreaterThan(22); // > 80 km/h in 5 s on gravel
    expect(maxSpeed).toBeLessThan(50);
    expect(car.gear).toBeGreaterThan(1);
    for (let i = 0; i < 120 * 5; i++) {
      car.step(PHYSICS_DT, { steer: 0, throttle: 0, brake: car.speed > 1 ? 1 : 0, handbrake: 0 });
      world.step();
    }
    expect(Math.abs(car.speed)).toBeLessThan(1.5);
    const up = car.body.rotation();
    expect(1 - 2 * (up.x * up.x + up.z * up.z)).toBeGreaterThan(0.8); // still upright
  });
});
