import { ACESFilmicToneMapping, DirectionalLight, HemisphereLight, PerspectiveCamera, Quaternion, Scene, Vector2, Vector3, WebGLRenderer } from 'three';
import { Input, type DriverInput } from './core/input';
import { PostFX } from './render/post';
import { createSkyEnvironment } from './render/sky';
import { createForestStage } from './stages/forest';
import { createSplatStreetStage } from './stages/splatStreet';
import type { Stage } from './stages/stage';
import { Hud } from './ui/hud';
import { Car } from './vehicle/car';
import { CAR_LAYER, CarModel, DRIVER_EYE } from './vehicle/carModel';
import { initPhysics, PHYSICS_DT } from './world/physicsWorld';

const params = new URLSearchParams(location.search);
const SEED = Number(params.get('seed') ?? 7);
const AUTOPILOT = params.has('auto');
const TOUCH = matchMedia('(pointer: coarse)').matches || params.has('touch');
/** ?stage=forest for the generated gravel stage; default is the scanned harbour. */
const STAGE = params.get('stage') ?? 'hvar';
/** Fixed internal resolution scale (disables dynamic resolution), e.g. ?scale=1 */
const FIXED_SCALE = params.has('scale') ? Number(params.get('scale')) : null;

async function boot() {
  await initPhysics();
  const options = { seed: SEED, touch: TOUCH, params };
  const stage: Stage = STAGE === 'forest' ? await createForestStage(options) : await createSplatStreetStage(STAGE, options);
  const world = stage.world;
  const car = new Car(world, stage.surfaceAt);
  const place = (p: { x: number; y: number; z: number; yaw: number }) => car.reset(p.x, p.y, p.z, p.yaw);
  place(stage.spawn());

  // --- Renderer + scene. Soft sky light, no shadow maps.
  const canvas = document.getElementById('game') as HTMLCanvasElement;
  const renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.autoClear = false;

  const scene = new Scene();
  scene.fog = stage.look.fog;
  const hemi = new HemisphereLight(0xe9f1f4, 0x39452c, 2.6);
  const sun = new DirectionalLight(0xfff6e8, 0.7);
  sun.position.set(0.3, 1, 0.2);
  hemi.layers.enableAll();
  sun.layers.enableAll();
  scene.add(hemi, sun);
  // Sky reflections (puddles, wet mud, car paint) come from a prefiltered sky environment.
  scene.environment = createSkyEnvironment(renderer);
  scene.environmentIntensity = 0.55;

  await stage.load(renderer, scene);

  const model = await CarModel.load(car);
  scene.add(model.group);

  const camera = new PerspectiveCamera(64, 1, 0.08, 900);
  camera.layers.enable(CAR_LAYER);
  const post = new PostFX(renderer, FIXED_SCALE, stage.look.displayReferred);
  const hud = new Hud();
  const input = new Input();
  if (stage.look.credit) document.getElementById('credit')!.textContent = stage.look.credit;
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
  const snap = () => {
    readBody();
    prevPos.copy(currPos);
    prevRot.copy(currRot);
  };
  snap();

  const auto: DriverInput = { steer: 0, throttle: 0, brake: 0, handbrake: 0 };
  const fwd = new Vector3();
  const autopilot = (): DriverInput => {
    const target = stage.aim(currPos.x, currPos.z, 10 + Math.abs(car.speed) * 0.5);
    if (!target) {
      auto.steer = 0;
      auto.throttle = 0;
      auto.brake = car.speed > 0.5 ? 1 : 0;
      auto.handbrake = 1;
      return auto;
    }
    fwd.set(0, 0, -1).applyQuaternion(currRot);
    const want = Math.atan2(-(target.x - currPos.x), -(target.z - currPos.z));
    let err = want - Math.atan2(-fwd.x, -fwd.z);
    while (err > Math.PI) err -= 2 * Math.PI;
    while (err < -Math.PI) err += 2 * Math.PI;
    auto.steer = Math.max(-1, Math.min(1, -err * 2.2));
    const cruise = 24 - Math.min(14, Math.abs(err) * 60);
    auto.throttle = car.speed < cruise ? 1 : 0;
    auto.brake = car.speed > cruise + 4 ? 0.6 : 0;
    auto.handbrake = 0;
    return auto;
  };

  let cockpit = !params.has('chase');
  const COCKPIT_PITCH = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -0.03);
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
    // Reset on request, or if the car has somehow left the world.
    if (input.consume('KeyR') || currPos.y < stage.heightAt(currPos.x, currPos.z) - 30) {
      place(stage.respawn(currPos.x, currPos.z));
      snap();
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

    // Interpolated car pose.
    const alpha = acc / PHYSICS_DT;
    model.group.position.lerpVectors(prevPos, currPos, alpha);
    model.group.quaternion.slerpQuaternions(prevRot, currRot, alpha);
    model.update(controls.steer);

    if (cockpit) {
      camera.position.set(DRIVER_EYE.x, DRIVER_EYE.y, DRIVER_EYE.z).applyQuaternion(model.group.quaternion).add(model.group.position);
      camera.quaternion.copy(model.group.quaternion).multiply(COCKPIT_PITCH);
    } else {
      fwd.set(0, 0, -1).applyQuaternion(model.group.quaternion);
      tmp.copy(model.group.position).addScaledVector(fwd, -6.5);
      tmp.y = Math.max(model.group.position.y + 2.3, stage.heightAt(model.group.position.x, model.group.position.z) + 1);
      chasePos.lerp(tmp, chasePos.lengthSq() === 0 ? 1 : 1 - Math.exp(-dt * 6));
      camera.position.copy(chasePos);
      camera.lookAt(tmp.copy(model.group.position).addScaledVector(fwd, 3).setY(model.group.position.y + 0.8));
    }
    camera.updateMatrixWorld();
    stage.update(camera.position, time);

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

    // Pass 1: world -> offscreen target. Pass 2: camera effects to screen. Pass 3: car, sharp, on top.
    camera.layers.set(0);
    scene.background = stage.look.background;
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

  if (import.meta.env.DEV) Object.assign(window, { rally: { car, stage, renderer, post, input } });
}

boot().catch((err) => {
  console.error(err);
  const el = document.getElementById('loading');
  if (el) el.textContent = `Failed to start: ${err?.message ?? err}`;
});
