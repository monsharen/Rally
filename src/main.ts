import { ACESFilmicToneMapping, DirectionalLight, HemisphereLight, PerspectiveCamera, Quaternion, Scene, Vector2, Vector3, WebGLRenderer } from 'three';
import { Input, type DriverInput } from './core/input';
import { GameAudio } from './game/audio';
import { formatTime, Race } from './game/race';
import { PostFX } from './render/post';
import { createSkyEnvironment } from './render/sky';
import { createForestStage } from './stages/forest';
import { createSplatStreetStage } from './stages/splatStreet';
import type { Stage } from './stages/stage';
import { Hud } from './ui/hud';
import { Car } from './vehicle/car';
import { CAR_LAYER, CarModel, DASHCAM } from './vehicle/carModel';
import { initPhysics, PHYSICS_DT } from './world/physicsWorld';

const params = new URLSearchParams(location.search);
const SEED = Number(params.get('seed') ?? 7);
const AUTOPILOT = params.has('auto');
const TOUCH = matchMedia('(pointer: coarse)').matches || params.has('touch');
/** The stage: scanned alleys of Muggia. ?stage=hvar (scanned harbour) and ?stage=forest (generated gravel) also exist. */
const STAGE = params.get('stage') ?? 'muggia';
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

  // Dashcam: a wide lens fixed to the car, looking over the bonnet.
  const camera = new PerspectiveCamera(72, 1, 0.08, 900);
  camera.layers.enable(CAR_LAYER);
  const post = new PostFX(renderer, FIXED_SCALE, stage.look.displayReferred);
  const hud = new Hud();
  const input = new Input();
  if (stage.look.credit) document.getElementById('credit')!.textContent = stage.look.credit;

  // --- The race: countdown, clock, best time, restart.
  const race = new Race(STAGE, stage.length);
  const audio = new GameAudio();
  const $ = (id: string) => document.getElementById(id)!;
  const banner = $('banner');
  const showBanner = (big: string, small = '', result = false) => {
    $('banner-big').textContent = big;
    $('banner-small').innerHTML = small;
    banner.className = `show${result ? ' result' : ''}`;
    ($('btn-again') as HTMLButtonElement).hidden = !result;
  };
  const hideBanner = () => (banner.className = '');
  const bestLabel = () => (race.best === null ? 'Best —' : `Best ${formatTime(race.best)}`);
  $('clock-best').textContent = bestLabel();
  $('start-best').textContent = race.best === null ? '' : `Your best: ${formatTime(race.best)}`;
  const restart = () => {
    place(stage.spawn());
    snap();
    race.start();
    hideBanner();
    $('clock-time').textContent = formatTime(0);
  };

  if (TOUCH) {
    document.body.classList.add('touch');
    input.attachTouch(canvas);
  }
  $('btn-restart').addEventListener('click', () => input.press('KeyR'));
  $('btn-recover').addEventListener('click', () => input.press('KeyT'));
  $('btn-mute').addEventListener('click', () => input.press('KeyM'));
  $('btn-again').addEventListener('click', () => input.press('KeyR'));
  $('start').classList.add('show');
  $('btn-start').addEventListener('click', async () => {
    // Sound and (on iOS) motion access both have to be asked for inside a tap.
    audio.unlock();
    if (TOUCH) {
      const tilt = await input.enableTilt();
      document.documentElement.requestFullscreen?.().then(
        () => (screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> }).lock?.('landscape').catch(() => {}),
        () => {},
      );
      if (!tilt) $('credit').textContent = 'Tilt sensor unavailable. ' + $('credit').textContent;
    }
    $('start').classList.remove('show');
    restart();
  });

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

  const CAMERA_PITCH = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -0.04);
  const HOLD: DriverInput = { steer: 0, throttle: 0, brake: 0, handbrake: 1 };
  const STOP: DriverInput = { steer: 0, throttle: 0, brake: 1, handbrake: 1 };
  let lastSpeed = 0;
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

    if (input.consume('KeyM')) $('btn-mute').textContent = audio.toggleMute() ? 'MUTED' : 'SOUND';
    if (input.consume('KeyR') && race.phase !== 'waiting') restart();
    // Back onto the road on request, or if the car has somehow left the world. The clock keeps running.
    if ((input.consume('KeyT') && race.phase === 'racing') || currPos.y < stage.heightAt(currPos.x, currPos.z) - 30) {
      place(stage.respawn(currPos.x, currPos.z));
      snap();
    }
    input.update(dt, car.speed);
    let controls = AUTOPILOT ? autopilot() : input.state;
    // Held on the line until the countdown ends; stopped after the finish.
    if (race.locked) {
      // (Full brake at a standstill would select reverse, so ease off once nearly stopped.)
      STOP.brake = car.speed > 1 ? 1 : 0;
      controls = race.phase === 'finished' ? STOP : HOLD;
    }

    for (const e of race.update(dt, race.phase === 'racing' ? stage.progress(currPos.x, currPos.z) : 0)) {
      if (e.type === 'count') {
        showBanner(String(e.n));
        audio.beep(440);
      } else if (e.type === 'go') {
        showBanner('GO');
        audio.beep(880, 0.4);
        setTimeout(() => race.phase === 'racing' && hideBanner(), 700);
      } else {
        const record = e.best ? '<span class="record">New best time!</span>' : `Best ${formatTime(race.best!)}`;
        showBanner(formatTime(e.time), `${record}<br />${TOUCH ? 'Tap RESTART' : 'Press R'} to go again`, true);
        audio.finish(e.best);
        $('clock-best').textContent = bestLabel();
      }
    }
    if (race.phase === 'racing' || race.phase === 'finished') $('clock-time').textContent = formatTime(race.time);
    ($('clock-progress') as HTMLElement).style.width = `${race.progress * 100}%`;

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
    model.update();

    camera.position.set(DASHCAM.x, DASHCAM.y, DASHCAM.z).applyQuaternion(model.group.quaternion).add(model.group.position);
    camera.quaternion.copy(model.group.quaternion).multiply(CAMERA_PITCH);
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
    const blur = Math.min(1, Math.max(0, (speed - 8) / 36)) * 0.16;

    // Sound follows the car; a sudden loss of speed is a hit.
    const slip = Math.max(...car.wheels.map((w) => w.slip));
    audio.update({ rpm: car.rpm, throttle: race.locked ? 0 : car.throttle, speed: car.speed, slip, grounded: car.wheels.some((w) => w.grounded) });
    if (lastSpeed - speed > 2.5 && dt < 0.05) audio.impact(Math.min(1, (lastSpeed - speed) / 10));
    lastSpeed = speed;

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

  if (import.meta.env.DEV) Object.assign(window, { rally: { car, stage, renderer, post, input, race } });
  // ?auto skips the start screen (no sound) - used for automated checks.
  if (AUTOPILOT) {
    $('start').classList.remove('show');
    restart();
  }
}

boot().catch((err) => {
  console.error(err);
  const el = document.getElementById('loading');
  if (el) el.textContent = `Failed to start: ${err?.message ?? err}`;
});
