import { Color, FogExp2 } from 'three';
import { createForest, type Forest } from '../world/forest';
import { createPhotoWalls } from '../world/photoWalls';
import { addTrunkColliders, createPhysicsWorld } from '../world/physicsWorld';
import { createSplatStage } from '../world/splatStage';
import { smooth, Terrain } from '../world/terrain';
import { createTerrainMesh } from '../world/terrainMesh';
import { loadBarkTexture, loadFoliageAtlas, loadGroundTextures } from '../world/textures';
import { createTrack } from '../world/track';
import { yawFromDirection, type Stage, type StageOptions } from './stage';

/** The generated gravel forest stage: heightmap terrain, photo forest, and a panorama-splat section. */
export async function createForestStage(opts: StageOptions): Promise<Stage> {
  const { seed, params, touch } = opts;
  const track = createTrack(seed);
  const terrain = new Terrain(track, seed);
  const world = createPhysicsWorld(terrain);

  /** Panorama-splat section: on by default, ?splat=0 turns it off, ?splat=3072 sets sampling width. */
  const splatParam = params.get('splat') ?? (touch ? '1536' : '2048');
  const splats = splatParam === '0' ? null : createSplatStage(track, terrain, seed);
  // Default start: a short run-up before the splat section.
  const start = Number(params.get('start') ?? (splats ? splats.index - 70 : 0));
  const startIndex = ((start % track.n) + track.n) % track.n;
  let nearest = startIndex;
  /** The timed stage is this many metres of the loop from the start line. */
  const length = Math.min(900, track.n - 20);
  let forest: Forest | null = null;

  const poseAt = (i: number) => ({
    x: track.x[i],
    y: track.y[i] + 0.7,
    z: track.z[i],
    yaw: yawFromDirection(track.tx[i], track.tz[i]),
  });
  /** Track sample nearest a position, searched around the last known one. */
  const locate = (x: number, z: number) => {
    let best = nearest;
    let bd = Infinity;
    for (let k = -60; k <= 60; k++) {
      const i = (nearest + k + track.n) % track.n;
      const d = (track.x[i] - x) ** 2 + (track.z[i] - z) ** 2;
      if (d < bd) {
        bd = d;
        best = i;
      }
    }
    return (nearest = best);
  };

  return {
    world,
    // Grip falls away and drag rises as you leave the packed gravel for the verge.
    surfaceAt(x, z) {
      const off = smooth(1.9, 3.2, terrain.roadDistAt(x, z));
      return { mu: 0.88 - 0.28 * off, rolling: 0.02 + 0.1 * off };
    },
    heightAt: (x, z) => terrain.heightAt(x, z),
    length,
    spawn() {
      nearest = startIndex;
      return poseAt(startIndex);
    },
    progress: (x, z) => (locate(x, z) - startIndex + track.n) % track.n,
    respawn: (x, z) => poseAt(locate(x, z)),
    aim(x, z, lookahead) {
      const i = (locate(x, z) + Math.round(lookahead)) % track.n;
      return { x: track.x[i], z: track.z[i] };
    },
    async load(renderer, scene) {
      const aniso = renderer.capabilities.getMaxAnisotropy();
      const [ground, atlas, bark, walls] = await Promise.all([
        loadGroundTextures(aniso),
        loadFoliageAtlas(),
        loadBarkTexture(),
        createPhotoWalls(track, terrain, seed, aniso, splats?.covers),
      ]);
      scene.add(walls);
      scene.add(createTerrainMesh(terrain, ground, seed));
      forest = createForest(track, terrain, atlas, bark, seed, splats?.covers);
      scene.add(forest.group);
      addTrunkColliders(world, forest.trunks);
      if (splats) await splats.load(renderer, scene, Number(splatParam) || 2048);
    },
    update(camera, time) {
      forest?.update(camera, time);
    },
    look: {
      // Overcast: bright white sky, pale haze.
      background: new Color().setRGB(2.4, 2.5, 2.5),
      fog: new FogExp2(new Color().setRGB(0.78, 0.86, 0.83), 0.0036),
      displayReferred: false,
    },
  };
}
