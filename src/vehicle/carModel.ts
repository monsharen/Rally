import { BoxGeometry, CylinderGeometry, Group, Mesh, MeshStandardMaterial, TorusGeometry, type Material } from 'three';
import { Car } from './car';

/** Render layer for the car, so it can be drawn after (and unaffected by) the world's motion blur. */
export const CAR_LAYER = 1;

/**
 * Placeholder car built from primitives: enough exterior for the chase camera and enough
 * interior (dash, pillars, roof, wheel, wipers, bonnet) to frame the cockpit view.
 * To be replaced by a real model; the origin is the centre of mass, -Z forward.
 */
export class CarModel {
  readonly group = new Group();
  private wheelPivots: Group[] = [];
  private wheelMeshes: Mesh[] = [];
  private steeringWheel: Group;

  constructor(private car: Car) {
    const paint = new MeshStandardMaterial({ color: 0xb4b8b4, roughness: 0.45, metalness: 0.1 });
    const dark = new MeshStandardMaterial({ color: 0x0c0d0e, roughness: 0.85 });
    const trim = new MeshStandardMaterial({ color: 0x1b1d20, roughness: 0.6 });
    const tyre = new MeshStandardMaterial({ color: 0x111111, roughness: 0.95 });

    const box = (w: number, h: number, d: number, x: number, y: number, z: number, mat: Material, rx = 0, rz = 0) => {
      const m = new Mesh(new BoxGeometry(w, h, d), mat);
      m.position.set(x, y, z);
      m.rotation.set(rx, 0, rz);
      this.group.add(m);
      return m;
    };

    // Exterior shell.
    box(1.76, 0.5, 4.1, 0, 0.02, 0, paint); // lower body
    box(1.6, 0.06, 1.25, 0, 0.33, -1.42, paint, 0.07); // bonnet
    box(1.5, 0.05, 1.7, 0, 1.0, 0.45, paint); // roof
    box(1.6, 0.32, 0.75, 0, 0.42, 1.65, paint); // boot
    box(1.5, 0.05, 0.4, 0, 0.82, 1.9, dark); // rear wing
    for (const s of [-1, 1]) {
      box(0.07, 0.72, 0.09, s * 0.74, 0.66, -0.52, trim, 0.72); // A pillar
      box(0.07, 0.62, 0.1, s * 0.76, 0.68, 0.5, trim); // B pillar
      box(0.07, 0.68, 0.1, s * 0.75, 0.68, 1.3, trim, -0.45); // C pillar
      box(0.06, 0.42, 1.9, s * 0.83, 0.3, 0.35, paint); // door upper
      box(0.2, 0.1, 0.12, s * 0.95, 0.5, -0.62, dark); // mirror
    }

    // Interior.
    box(1.56, 0.1, 0.55, 0, 0.38, -0.62, dark); // dash top
    box(1.56, 0.3, 0.12, 0, 0.26, -0.36, dark); // dash face
    box(0.32, 0.07, 0.2, -0.37, 0.45, -0.5, dark); // instrument hood
    box(0.62, 0.014, 0.022, -0.3, 0.45, -0.88, dark, 0, 0.09); // wipers
    box(0.62, 0.014, 0.022, 0.34, 0.45, -0.88, dark, 0, 0.09);
    box(1.46, 0.02, 1.66, 0, 0.965, 0.45, dark); // headliner

    this.steeringWheel = new Group();
    const rim = new Mesh(new TorusGeometry(0.165, 0.018, 8, 24), dark);
    const spoke = new Mesh(new BoxGeometry(0.31, 0.035, 0.02), trim);
    this.steeringWheel.add(rim, spoke);
    const column = new Group();
    column.position.set(-0.37, 0.4, -0.22);
    column.rotation.x = -0.35;
    column.add(this.steeringWheel);
    this.group.add(column);

    // Wheels.
    const wheelGeo = new CylinderGeometry(Car.WHEEL_RADIUS, Car.WHEEL_RADIUS, 0.22, 20);
    wheelGeo.rotateZ(Math.PI / 2);
    const hubGeo = new BoxGeometry(0.24, 0.36, 0.08);
    for (const w of car.wheels) {
      const pivot = new Group();
      const mesh = new Mesh(wheelGeo, tyre);
      mesh.add(new Mesh(hubGeo, trim));
      pivot.add(mesh);
      pivot.position.copy(w.mount);
      this.group.add(pivot);
      this.wheelPivots.push(pivot);
      this.wheelMeshes.push(mesh);
    }

    this.group.traverse((o) => o.layers.set(CAR_LAYER));
  }

  update(steerInput: number): void {
    this.car.wheels.forEach((w, i) => {
      this.wheelPivots[i].position.y = w.mount.y - (Car.TRAVEL - w.compression);
      this.wheelPivots[i].rotation.y = w.steer;
      this.wheelMeshes[i].rotation.x = -w.spin;
    });
    this.steeringWheel.rotation.z = -steerInput * 2.2;
  }
}
