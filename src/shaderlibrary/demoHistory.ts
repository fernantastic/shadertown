export class DemoHistory<T> {
  private past: T[] = [];
  private future: T[] = [];
  private current: T;
  private group: object | null = null;

  constructor(initial: T, private readonly limit = 200) {
    this.current = structuredClone(initial);
  }

  record(value: T, group: object | null = null): void {
    if (JSON.stringify(value) === JSON.stringify(this.current)) return;
    if (!group || group !== this.group) {
      this.past.push(this.current);
      if (this.past.length > this.limit) this.past.shift();
    }
    this.current = structuredClone(value);
    this.future = [];
    this.group = group;
  }

  replace(value: T): void {
    this.current = structuredClone(value);
    this.group = null;
  }

  undo(): T | null {
    if (!this.past.length) return null;
    this.future.push(this.current);
    this.current = this.past.pop()!;
    this.group = null;
    return structuredClone(this.current);
  }

  redo(): T | null {
    if (!this.future.length) return null;
    this.past.push(this.current);
    if (this.past.length > this.limit) this.past.shift();
    this.current = this.future.pop()!;
    this.group = null;
    return structuredClone(this.current);
  }
}
