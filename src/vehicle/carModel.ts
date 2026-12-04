import { Color, Group, Mesh, MeshBasicMaterial, MeshPhysicalMaterial, MeshStandardMaterial, MultiplyBlending, PlaneGeometry, TextureLoader, type Object3D } from 'three';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { Car } from './car';

/** Render layer for the car, so it can be drawn after (and unaffected by) the world's motion blur. */
export const CAR_LAYER = 1;

/**
 * The car you see: "Ferrari 458 Italia" by vicent091036 (via the three.js examples), a full
 * exterior and interior with separate wheels and steering wheel.
 *
 * The model is in metres with its nose towards -Z, like the physics body. It is shifted so its
 * wheels sit where the physics wheels are, and each wheel then follows its own suspension,
 * steering angle and spin.
 */

/** Model-space point that sits at the physics body's origin (centre of mass). */
const MODEL_ORIGIN = { y: 0.36 + (Car.TRAVEL - Car.STATIC_COMPRESSION), z: 0.225 };
/** Driver's eye point, relative to the physics body. */
export const DRIVER_EYE = { x: -0.35, y: 1.02 - MODEL_ORIGIN.y, z: 0.12 - MODEL_ORIGIN.z };
// Physics wheel order is FL, FR, RL, RR.
const WHEEL_NODES = ['wheel_fl', 'wheel_fr', 'wheel_rl', 'wheel_rr'];

export class CarModel {
  readonly group = new Group();
  private wheels: { node: Object3D; baseY: number }[] = [];
  private steeringWheel: Object3D | null = null;

  private constructor(private car: Car) {}

  static async load(car: Car): Promise<CarModel> {
    const base = import.meta.env.BASE_URL;
    const draco = new DRACOLoader().setDecoderPath(`${base}draco/`);
    const gltf = await new GLTFLoader().setDRACOLoader(draco).loadAsync(`${base}models/ferrari.glb`);
    draco.dispose();
    const self = new CarModel(car);
    const model = gltf.scene;
    model.position.set(0, -MODEL_ORIGIN.y, -MODEL_ORIGIN.z);

    const paint = new MeshPhysicalMaterial({ color: new Color(0x9c0b10), metalness: 0.9, roughness: 0.45, clearcoat: 1, clearcoatRoughness: 0.04 });
    const metal = new MeshStandardMaterial({ color: 0xcfd2d6, metalness: 1, roughness: 0.35 });
    // Tinted from outside; invisible from the driver's seat (back faces are not drawn).
    const glass = new MeshStandardMaterial({ color: 0x0c1014, metalness: 0.2, roughness: 0.05, transparent: true, opacity: 0.38 });
    const named = (name: string) => model.getObjectByName(name) as Mesh | undefined;
    const body = named('body');
    if (body) body.material = paint;
    const windows = named('glass');
    if (windows) windows.material = glass;
    for (const name of ['rim_fl', 'rim_fr', 'rim_rl', 'rim_rr']) {
      const rim = named(name);
      if (rim) rim.material = metal;
    }

    // The cabin gets full sky light with nothing to shade it, which washes it out; a real cabin
    // sits in the shadow of the roof and doors, so darken its surfaces.
    const cabin = new Set(['trim', 'plastic_gray', 'leather', 'interior_light', 'interior_dark', 'carpet', 'carbon_fibre_trim', 'carbon_fibre', 'metal']);
    const dimmed = new Set<unknown>();
    model.traverse((o) => {
      const mesh = o as Mesh;
      if (!mesh.isMesh || !(cabin.has(mesh.name) || mesh.name.startsWith('steering_'))) return;
      const mat = mesh.material as MeshStandardMaterial;
      if (dimmed.has(mat)) return;
      dimmed.add(mat);
      mat.color.multiplyScalar(0.3);
      mat.envMapIntensity = 0.25;
    });

    for (const name of WHEEL_NODES) {
      const node = model.getObjectByName(name);
      if (!node) throw new Error(`Car model is missing ${name}`);
      node.rotation.order = 'YXZ'; // steer, then spin
      self.wheels.push({ node, baseY: node.position.y });
    }
    self.steeringWheel = model.getObjectByName('steering_wheel') ?? null;

    // Soft contact shadow under the car.
    const shadowMap = await new TextureLoader().loadAsync(`${base}models/ferrari_ao.png`);
    const shadow = new Mesh(
      new PlaneGeometry(0.655 * 4, 1.3 * 4),
      new MeshBasicMaterial({ map: shadowMap, blending: MultiplyBlending, toneMapped: false, transparent: true, premultipliedAlpha: true, depthWrite: false }),
    );
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.01;
    shadow.renderOrder = -1;
    model.add(shadow);

    self.group.add(model);
    self.group.traverse((o) => o.layers.set(CAR_LAYER));
    return self;
  }

  update(steerInput: number): void {
    this.car.wheels.forEach((w, i) => {
      const { node, baseY } = this.wheels[i];
      node.position.y = baseY + (w.compression - Car.STATIC_COMPRESSION);
      node.rotation.y = w.steer;
      node.rotation.x = -w.spin;
    });
    if (this.steeringWheel) this.steeringWheel.rotation.z = -steerInput * 2.2;
  }
}
