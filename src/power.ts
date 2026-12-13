type Input = { id: number; start: number; range: number };
export class PullPower {
  private pointer: Input | null = null;
  value = 0;
  constructor(update: (value: number) => void, fire: (value: number) => void) {
    this.update = update;
    this.fire = fire;
  }
  private update: (value: number) => void;
  private fire: (value: number) => void;

  get dragging() { return this.pointer !== null; }

  start(id: number, y: number, range: number) {
    if (this.pointer) return false;
    this.pointer = { id, start: y, range: Math.max(1, range) };
    this.set(0);
    return true;
  }

  move(id: number, y: number) {
    if (this.pointer?.id !== id) return;
    this.set((y - this.pointer.start) / this.pointer.range);
  }

  end(id: number, y: number) {
    if (this.pointer?.id !== id) return;
    this.move(id, y);
    this.pointer = null;
    this.release();
  }

  cancel(id?: number) {
    if (id !== undefined && this.pointer?.id !== id) return;
    this.pointer = null;
    this.set(0);
  }

  nudge(delta: number) {
    if (!this.pointer) this.set(this.value + delta);
  }

  release() {
    if (this.pointer) return;
    const value = this.value;
    this.set(0);
    if (value > 0) this.fire(value);
  }

  private set(value: number) {
    this.value = Math.max(0, Math.min(1, value));
    this.update(this.value);
  }
}
