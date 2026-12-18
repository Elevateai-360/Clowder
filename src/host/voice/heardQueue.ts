/**
 * Small helpers for delivering what "Hey Chief" heard. Pure: no electron, no node imports.
 */

/**
 * Delivers requests in the order they were heard, even when a later request's cloud answer comes
 * back first. With nothing pending, a plain value is delivered in the same call.
 */
export class InOrder {
  private tail: Promise<void> | null = null;
  private pending = 0;

  add<T>(value: T | Promise<T>, deliver: (v: T) => void): void {
    if (this.pending === 0 && !(value instanceof Promise)) {
      deliver(value);
      return;
    }
    this.pending++;
    const before = this.tail ?? Promise.resolve();
    const done = before
      .then(() => value)
      .then(deliver, () => undefined) // a failed answer is skipped, not a blocker
      .finally(() => {
        this.pending--;
        if (this.pending === 0) this.tail = null;
      });
    this.tail = done;
  }
}

/** Values kept per request (keyed by when its text was ready) until its timing is recorded. */
export class ByRequest<V> {
  private readonly items = new Map<number, V>();

  constructor(private readonly cap = 20) {}

  put(at: number, v: V): void {
    this.items.delete(at);
    this.items.set(at, v);
    while (this.items.size > this.cap) this.items.delete(this.items.keys().next().value as number);
  }

  take(at: number): V | undefined {
    const v = this.items.get(at);
    this.items.delete(at);
    return v;
  }
}
