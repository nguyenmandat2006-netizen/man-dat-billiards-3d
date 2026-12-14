import { MathUtils, Quaternion, Vector3 } from 'three';
import type { Ball } from './physics.ts';

export class CameraMotion {
  private readonly velocity = new Vector3();
  private readonly acceleration = new Vector3();
  private angularSpeed = 0;

  reset() {
    this.velocity.set(0, 0, 0);
    this.angularSpeed = 0;
  }

  update(eye: Vector3, rotation: Quaternion, destination: Vector3, orientation: Quaternion, dt: number) {
    // Integrate the camera spring at small intervals even when the display drops frames.
    const steps = Math.max(1, Math.ceil(dt * 120));
    const h = dt / steps;
    const omega = 2 / .27;
    for (let i = 0; i < steps; i++) {
      this.acceleration.subVectors(destination, eye).multiplyScalar(omega ** 2)
        .addScaledVector(this.velocity, -2 * omega).clampLength(0, 28);
      this.velocity.addScaledVector(this.acceleration, h).clampLength(0, 5.6);
      eye.addScaledVector(this.velocity, h);
      const angle = rotation.angleTo(orientation);
      const desiredSpeed = Math.min(3.2, angle * 5.5);
      this.angularSpeed += MathUtils.clamp(desiredSpeed - this.angularSpeed, -12 * h, 12 * h);
      if (angle > 1e-6) rotation.slerp(orientation, Math.min(1, this.angularSpeed * h / angle));
    }
    return eye.distanceToSquared(destination) < .0004 && this.velocity.lengthSq() < .01 &&
      rotation.angleTo(orientation) < .015 && this.angularSpeed < .08;
  }
}

export type CameraSample = { previous: Float64Array; blend: number };

export class FollowFocus {
  readonly center = new Vector3();
  spread = 0;
  private readonly region = new Vector3();

  reset(cue: Ball) {
    this.region.set(cue.x, 0, cue.z);
    this.center.copy(this.region);
    this.spread = 0;
  }

  update(cue: Ball, balls: Ball[], dt: number, sample?: CameraSample) {
    let total = 0, active = 0, x = 0, z = 0;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [i, ball] of balls.entries()) {
      if (ball.state !== 'table') continue;
      const weight = MathUtils.smoothstep(Math.hypot(ball.vx, ball.vz), .08, .42);
      if (weight <= 0) continue;
      const px = sample ? MathUtils.lerp(sample.previous[i * 2], ball.x, sample.blend) : ball.x;
      const pz = sample ? MathUtils.lerp(sample.previous[i * 2 + 1], ball.z, sample.blend) : ball.z;
      const influence = weight * (ball.id === cue.id ? 3 : 1);
      x += px * influence;
      z += pz * influence;
      total += influence;
      active += weight;
      minX = Math.min(minX, px); maxX = Math.max(maxX, px);
      minZ = Math.min(minZ, pz); maxZ = Math.max(maxZ, pz);
    }
    if (total >= .22) {
      x /= total;
      z /= total;
      const drift = Math.hypot(x - this.region.x, z - this.region.z);
      // Follow a region of play with a dead zone instead of selecting a new ball on each hit.
      const amount = Math.max(0, drift - .11) / Math.max(.001, drift);
      this.region.x += (x - this.region.x) * amount;
      this.region.z += (z - this.region.z) * amount;
    }
    this.center.lerp(this.region, 1 - Math.exp(-dt / .34));
    const extent = total ? Math.hypot(maxX - minX, maxZ - minZ) : 0;
    const wide = MathUtils.smoothstep(active, 1.5, 6) * MathUtils.lerp(.56, 1, MathUtils.smoothstep(extent, .15, 1.6));
    const framing = active > .22 ? Math.max(wide, this.spread) : 0;
    this.spread = MathUtils.damp(this.spread, framing, active > .22 ? 3 : .95, dt);
  }
}
