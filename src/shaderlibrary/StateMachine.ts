export type StateConfig<S extends string> = {
  [K in S]?: {
    onEnter?: (from: S | null) => void;
    onExit?: (to: S) => void;
  };
};

export class StateMachine<S extends string> {
  private _state: S;
  private config: StateConfig<S>;

  constructor(initial: S, config: StateConfig<S> = {}) {
    this._state = initial;
    this.config = config;
    this.config[initial]?.onEnter?.(null);
  }

  get state(): S {
    return this._state;
  }

  is(state: S): boolean {
    return this._state === state;
  }

  /**
   * Transition to a new state. No-ops if already in that state.
   * Calls onExit on the current state, then onEnter on the next.
   */
  go(next: S): void {
    if (this._state === next) {
      return;
    }

    const prev = this._state;
    this.config[prev]?.onExit?.(next);
    this._state = next;
    this.config[next]?.onEnter?.(prev);
  }
}
