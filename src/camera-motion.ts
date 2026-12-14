import { MathUtils, Quaternion, Vector3 } from 'three';
import type { Ball, Table } from './physics.ts';

export class CameraMotion {
  private readonly velocity = new Vector3();
  private readonly acceleration = new Vector3();
  private angularSpeed = 0;

  reset() {
    this.velocity.set(0, 0, 0);
    this.angularSpeed = 0;
  }

  update(eye: Vector3, rotation: Quaternion, destination: Vector3, orientation: Quaternion, dt: number, tracking = false) {
    // Integrate the camera spring at small intervals even when the display drops frames.
    const steps = Math.max(1, Math.ceil(dt * 120));
    const h = dt / steps;
    const omega = 2 / (tracking ? .37 : .27);
    const speed = tracking ? 1.35 : 5.6;
    const acceleration = tracking ? 7 : 28;
    const turnSpeed = tracking ? 1.15 : 3.2;
    for (let i = 0; i < steps; i++) {
      this.acceleration.subVectors(destination, eye).multiplyScalar(omega ** 2)
        .addScaledVector(this.velocity, -2 * omega).clampLength(0, acceleration);
      this.velocity.addScaledVector(this.acceleration, h).clampLength(0, speed);
      eye.addScaledVector(this.velocity, h);
      const angle = rotation.angleTo(orientation);
      const desiredSpeed = Math.min(turnSpeed, angle * 5.5);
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

  update(cue: Ball, balls: Ball[], table: Table, dt: number, sample?: CameraSample) {
    let total = 0, active = 0, x = 0, z = 0;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [i, ball] of balls.entries()) {
      if (ball.state !== 'table') continue;
      const speed = Math.hypot(ball.vx, ball.vz);
      const weight = MathUtils.smoothstep(speed, .085, .42);
      if (weight <= 0) continue;
      const px = sample ? MathUtils.lerp(sample.previous[i * 2], ball.x, sample.blend) : ball.x;
      const pz = sample ? MathUtils.lerp(sample.previous[i * 2 + 1], ball.z, sample.blend) : ball.z;
      let pocketWeight = 0;
      if (speed > .18) {
        for (const pocket of table.pockets) {
          const dx = pocket.x - px, dz = pocket.z - pz;
          const distance = Math.hypot(dx, dz);
          if (distance >= .42) continue;
          const approach = (dx * ball.vx + dz * ball.vz) / Math.max(.001, distance * speed);
          pocketWeight = Math.max(pocketWeight, (1 - MathUtils.smoothstep(distance, .08, .42)) *
            MathUtils.smoothstep(approach, .58, .94));
        }
      }
      const separation = Math.hypot(px - this.center.x, pz - this.center.z);
      const locality = 1 - .35 * MathUtils.smoothstep(separation, .52, 1.4);
      const influence = weight * (ball.id === cue.id ? 3.2 : locality + .8 * pocketWeight);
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
    this.center.lerp(this.region, 1 - Math.exp(-dt / .28));
    const extent = total ? Math.hypot(maxX - minX, maxZ - minZ) : 0;
    const wide = MathUtils.smoothstep(active, 1.7, 6.5) * MathUtils.smoothstep(extent, .48, 1.65);
    this.spread = MathUtils.damp(this.spread, wide, wide > this.spread ? 3 : 1.05, dt);
  }
}

export class FollowCamera {
  private readonly bearing = new Vector3();
  private readonly sourceEye = new Vector3();
  private readonly sourceRotation = new Quaternion();
  private readonly easedEye = new Vector3();
  private readonly easedRotation = new Quaternion();
  private elapsed = 0;

  start(cue: Ball, angle: number, eye: Vector3, rotation: Quaternion) {
    // Choose the shoulder once per shot, on the side with more room to see the action.
    const x = Math.cos(angle), z = Math.sin(angle);
    const turn = (x * cue.z - z * cue.x > .12 ? -1 : 1) * .69;
    this.bearing.set(-x * Math.cos(turn) - z * Math.sin(turn), 0, -z * Math.cos(turn) + x * Math.sin(turn));
    this.sourceEye.copy(eye);
    this.sourceRotation.copy(rotation);
    this.elapsed = 0;
  }

  compose(center: Vector3, spread: number, table: Table, portrait: boolean, eye: Vector3, target: Vector3) {
    target.set(
      MathUtils.clamp(center.x * .83, -table.x * .81, table.x * .81),
      .038,
      MathUtils.clamp(center.z * .79, -table.z * .78, table.z * .78),
    );
    // Frame the shot rather than fitting every rail, which drives the camera upward.
    eye.copy(target).addScaledVector(this.bearing, (portrait ? 1.83 : 1.64) + .19 * spread);
    eye.y += 1.09 + .12 * spread;
  }

  enter(eye: Vector3, rotation: Quaternion, destination: Vector3, orientation: Quaternion, dt: number) {
    const duration = .54;
    if (this.elapsed >= duration) return false;
    this.elapsed = Math.min(duration, this.elapsed + dt);
    const t = this.elapsed / duration;
    const blend = t ** 3 * (10 + t * (-15 + 6 * t));
    this.easedEye.copy(this.sourceEye).lerp(destination, blend).sub(eye).clampLength(0, 5.2 * dt);
    eye.add(this.easedEye);
    this.easedRotation.copy(this.sourceRotation).slerp(orientation, blend);
    rotation.rotateTowards(this.easedRotation, 3.0 * dt);
    return true;
  }

  finishEntry() { this.elapsed = Infinity; }
}
