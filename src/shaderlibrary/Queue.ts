/**
 * A tiny cyclic queue. Holds an ordered list of items and tracks a current
 * position; `next()` advances (wrapping around) and returns the new current.
 */
export class Queue<T> {
  private items: T[];
  private index = 0;

  constructor(items: T[]) {
    this.items = [...items];
  }

  /** The item at the current position. */
  current(): T {
    return this.items[this.index];
  }

  /** Advance to the next item (wrapping) and return it. */
  next(): T {
    this.index = (this.index + 1) % this.items.length;
    return this.items[this.index];
  }

  /** Go back to the previous item (wrapping) and return it. */
  prev(): T {
    this.index = (this.index - 1 + this.items.length) % this.items.length;
    return this.items[this.index];
  }

  /** Return all items (ordered). */
  getItems(): T[] {
    return [...this.items];
  }

  /** Move the current position to a specific item, if present. */
  setTo(item: T): void {
    const i = this.items.indexOf(item);
    if (i >= 0) this.index = i;
  }
}
