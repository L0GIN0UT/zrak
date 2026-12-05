/** A tiny store: one state object, one pure reducer, listeners called after each change. */

export type Listener<S> = (state: S, previous: S) => void;

export class Store<S, A> {
  private current: S;
  private readonly listeners = new Set<Listener<S>>();

  constructor(
    initial: S,
    private readonly reduce: (state: S, action: A) => S,
  ) {
    this.current = initial;
  }

  get state(): S {
    return this.current;
  }

  dispatch(action: A): void {
    const previous = this.current;
    const next = this.reduce(previous, action);
    if (next === previous) return;
    this.current = next;
    for (const listener of [...this.listeners]) listener(next, previous);
  }

  subscribe(listener: Listener<S>): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
