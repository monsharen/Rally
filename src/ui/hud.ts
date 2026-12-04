import { Car } from '../vehicle/car';

export class Hud {
  private speed = document.getElementById('hud-speed')!;
  private gear = document.getElementById('hud-gear')!;
  private rpm = document.getElementById('hud-rpm')!;
  private bar = document.getElementById('hud-bar')!;

  update(car: Car): void {
    this.speed.textContent = String(Math.round(Math.abs(car.speed) * 3.6)).padStart(3, '0');
    this.gear.textContent = car.gear === -1 ? 'R' : String(car.gear);
    this.rpm.textContent = String(Math.round(car.rpm / 10) * 10);
    const f = car.rpm / Car.REDLINE;
    this.bar.style.width = `${Math.min(100, f * 100)}%`;
    this.bar.style.background = f > 0.9 ? '#e5484d' : '#4fd04f';
  }
}
