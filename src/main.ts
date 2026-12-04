import { ACESFilmicToneMapping, Color, DirectionalLight, FogExp2, HemisphereLight, PerspectiveCamera, Quaternion, Scene, Vector2, Vector3, WebGLRenderer } from 'three';
import { Input, type DriverInput } from './core/input';
import { PostFX } from './render/post';
import { Hud } from './ui/hud';
import { Car } from './vehicle/car';
import { CAR_LAYER, CarModel } from './vehicle/carModel';
import { createForest } from './world/forest';
import { addTrunkColliders, createPhysicsWorld, initPhysics, PHYSICS_DT } from './world/physicsWorld';
import { smooth, Terrain } from './world/terrain';
import { createTerrainMesh } from './world/terrainMesh';
import { loadBarkTexture, loadFoliageAtlas, loadGroundTextures } from './world/textures';
import { createPhotoWalls } from './world/photoWalls';
import { createSplatStage } from './world/splatStage';
import { createSkyEnvironment } from './render/sky';
import { createTrack } from './world/track';

const params = new URLSearchParams(location.search);
const SEED = Number(params.get('seed') ?? 7);
const AUTOPILOT = params.has('auto');
/** Gaussian-splat section: on by default, ?splat=0 turns it off, ?splat=3072 sets panorama sampling width. */
const TOUCH = matchMedia('(pointer: coarse)').matches || params.has('touch');
const SPLAT = params.get('splat') ?? (TOUCH ? '1536' : '2048');
/** Fixed internal resolution scale (disables dynamic resolution), e.g. ?scale=1 */
const FIXED_SCALE = params.has('scale') ? Number(params.get('scale')) : null;

async function boot() {
  await initPhysics();

  // --- Stage data, physics.
  const track = createTrack(SEED);
  const terrain = new Terrain(track, SEED);
  const world = createPhysicsWorld(terrain);
  const car = new Car(world, (x, z) => {
    // Grip falls away and drag rises as you leave the packed gravel for the verge.
    const off = smooth(1.9, 3.2, terrain.roadDistAt(x, z));
    return { mu: 0.88 - 0.28 * off, rolling: 0.02 + 0.1 * off };
  });
  const spawnAt = (i: number) =>
    car.reset(track.x[i], track.y[i] + 0.7, track.z[i], Math.atan2(-track.tx[i], -track.tz[i]));
  const splats = SPLAT === '0' ? null : createSplatStage(track, terrain, SEED);
  // Default spawn: a short run-up before the splat section.
  const START = Number(params.get('start') ?? (splats ? splats.index - 70 : 0));
  spawnAt(((START % track.n) + track.n) % track.n);

  // --- Renderer + scene. Overcast: bright white sky, soft sky light, no shadow maps.
  const canvas = document.getElementById('game') as HTMLCanvasElement;
  const renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.autoClear = false;

  const scene = new Scene();
  const sky = new Color().setRGB(2.4, 2.5, 2.5);
  scene.background = sky;
  scene.fog = new FogExp2(new Color().setRGB(0.78, 0.86, 0.83), 0.0036);
  const hemi = new HemisphereLight(0xe9f1f4, 0x39452c, 2.6);
  const sun = new DirectionalLight(0xfff6e8, 0.7);
  sun.position.set(0.3, 1, 0.2);
  hemi.layers.enableAll();
  sun.layers.enableAll();
  scene.add(hemi, sun);

  // Sky reflections (puddles, wet mud, car paint) come from a prefiltered overcast-sky environment.
  scene.environment = createSkyEnvironment(renderer);
  scene.environmentIntensity = 0.55;
  const aniso = renderer.capabilities.getMaxAnisotropy();
  const [ground, atlas, bark, walls] = await Promise.all([
    loadGroundTextures(aniso),
    loadFoliageAtlas(),
    loadBarkTexture(),
    createPhotoWalls(track, terrain, SEED, aniso, splats?.covers),
  ]);
  scene.add(walls);
  scene.add(createTerrainMesh(terrain, ground, SEED));
  const forest = createForest(track, terrain, atlas, bark, SEED, splats?.covers);
  scene.add(forest.group);
  addTrunkColliders(world, forest.trunks);

  const splatCount = splats ? await splats.load(renderer, scene, Number(SPLAT) || 2048) : 0;

  const model = new CarModel(car);
  scene.add(model.group);

  const camera = new PerspectiveCamera(64, 1, 0.08, 900);
  camera.layers.enable(CAR_LAYER);
  const post = new PostFX(renderer, FIXED_SCALE);
  const hud = new Hud();
  const input = new Input();
  if (TOUCH) {
    document.body.classList.add('touch');
    input.attachTouch(canvas);
    document.getElementById('btn-cam')!.addEventListener('click', () => input.press('KeyC'));
    document.getElementById('btn-reset')!.addEventListener('click', () => input.press('KeyR'));
    document.getElementById('btn-start')!.addEventListener('click', async () => {
      // Motion access has to be asked for inside a tap (iOS). Fullscreen + landscape lock where supported.
      const tilt = await input.enableTilt();
      document.documentElement.requestFullscreen?.().then(
        () => (screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> }).lock?.('landscape').catch(() => {}),
        () => {},
      );
      document.body.classList.add('started');
      if (!tilt) document.getElementById('help')!.textContent = 'Tilt sensor unavailable';
    });
  }

  const resize = () => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    const size = renderer.getDrawingBufferSize(new Vector2());
    post.setSize(size.x, size.y);
  };
  window.addEventListener('resize', resize);
  resize();

  // --- Simulation state (fixed step, rendered with interpolation).
  const prevPos = new Vector3();
  const currPos = new Vector3();
  const prevRot = new Quaternion();
  const currRot = new Quaternion();
  const readBody = () => {
    const t = car.body.translation();
    const r = car.body.rotation();
    currPos.set(t.x, t.y, t.z);
    currRot.set(r.x, r.y, r.z, r.w);
  };
  readBody();
  prevPos.copy(currPos);
  prevRot.copy(currRot);

  let nearest = ((START % track.n) + track.n) % track.n;
  const updateNearest = () => {
    let best = nearest;
    let bd = Infinity;
    for (let k = -60; k <= 60; k++) {
      const i = (nearest + k + track.n) % track.n;
      const d = (track.x[i] - currPos.x) ** 2 + (track.z[i] - currPos.z) ** 2;
      if (d < bd) {
        bd = d;
        best = i;
      }
    }
    nearest = best;
  };

  const auto: DriverInput = { steer: 0, throttle: 0, brake: 0, handbrake: 0 };
  const fwd = new Vector3();
  const autopilot = (): DriverInput => {
    const look = (nearest + 10 + Math.round(Math.abs(car.speed) * 0.5)) % track.n;
    fwd.set(0, 0, -1).applyQuaternion(currRot);
    const want = Math.atan2(-(track.x[look] - currPos.x), -(track.z[look] - currPos.z));
    let err = want - Math.atan2(-fwd.x, -fwd.z);
    while (err > Math.PI) err -= 2 * Math.PI;
    while (err < -Math.PI) err += 2 * Math.PI;
    auto.steer = Math.max(-1, Math.min(1, -err * 2.2));
    const target = 24 - Math.min(14, Math.abs(err) * 60);
    auto.throttle = car.speed < target ? 1 : 0;
    auto.brake = car.speed > target + 4 ? 0.6 : 0;
    return auto;
  };

  let cockpit = !params.has('chase');
  const COCKPIT_PITCH = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), 0.05);
  const chasePos = new Vector3();
  const tmp = new Vector3();
  const vel = new Vector3();
  let acc = 0;
  let last = performance.now();
  let time = 0;

  document.getElementById('loading')?.remove();

  const frame = (now: number) => {
    requestAnimationFrame(frame);
    const frameMs = now - last;
    const dt = Math.min(0.1, frameMs / 1000);
    last = now;
    time += dt;

    if (input.consume('KeyC')) cockpit = !cockpit;
    if (input.consume('KeyR')) {
      spawnAt(nearest);
      readBody();
      prevPos.copy(currPos);
      prevRot.copy(currRot);
    }
    input.update(dt, car.speed);
    const controls = AUTOPILOT ? autopilot() : input.state;

    acc += dt;
    while (acc >= PHYSICS_DT) {
      prevPos.copy(currPos);
      prevRot.copy(currRot);
      car.step(PHYSICS_DT, controls);
      world.step();
      readBody();
      acc -= PHYSICS_DT;
    }
    updateNearest();

    // Interpolated car pose.
    const alpha = acc / PHYSICS_DT;
    model.group.position.lerpVectors(prevPos, currPos, alpha);
    model.group.quaternion.slerpQuaternions(prevRot, currRot, alpha);
    model.update(controls.steer);

    if (cockpit) {
      camera.position.set(0, 0.8, -0.55).applyQuaternion(model.group.quaternion).add(model.group.position);
      camera.quaternion.copy(model.group.quaternion).multiply(COCKPIT_PITCH);
    } else {
      fwd.set(0, 0, -1).applyQuaternion(model.group.quaternion);
      tmp.copy(model.group.position).addScaledVector(fwd, -6.5);
      tmp.y = Math.max(tmp.y + 2.3, terrain.heightAt(tmp.x, tmp.z) + 1);
      chasePos.lerp(tmp, chasePos.lengthSq() === 0 ? 1 : 1 - Math.exp(-dt * 6));
      camera.position.copy(chasePos);
      camera.lookAt(tmp.copy(model.group.position).addScaledVector(fwd, 3).setY(model.group.position.y + 0.8));
    }
    camera.updateMatrixWorld();
    forest.update(camera.position, time);

    // Blur streaks away from where we're heading.
    const lv = car.body.linvel();
    vel.set(lv.x, lv.y, lv.z);
    const speed = vel.length();
    let cx = 0.5;
    let cy = 0.5;
    if (speed > 3) {
      tmp.copy(camera.position).addScaledVector(vel, 40 / speed).project(camera);
      if (tmp.z < 1) {
        cx = Math.min(0.8, Math.max(0.2, tmp.x * 0.5 + 0.5));
        cy = Math.min(0.75, Math.max(0.3, tmp.y * 0.5 + 0.5));
      }
    }
    const blur = Math.min(1, Math.max(0, (speed - 8) / 36)) * (cockpit ? 0.16 : 0.06);

    // Pass 1: world -> HDR target. Pass 2: blur/tonemap to screen. Pass 3: car, sharp, on top.
    camera.layers.set(0);
    scene.background = sky;
    renderer.setRenderTarget(post.target);
    renderer.clear();
    renderer.render(scene, camera);
    post.present(blur, cx, cy, time);
    camera.layers.set(CAR_LAYER);
    scene.background = null;
    renderer.clearDepth();
    renderer.render(scene, camera);

    post.adapt(frameMs);
    hud.update(car);
  };
  requestAnimationFrame(frame);

  if (import.meta.env.DEV) {
    Object.assign(window, { rally: { car, track, terrain, forest, renderer, post, spawnAt, splats, splatCount, input } });
    console.info('forest', forest.stats, 'splats', splatCount, 'at', splats?.index);
  }
}

boot();
