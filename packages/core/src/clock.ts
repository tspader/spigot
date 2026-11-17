export namespace Clock {
  export type Source = { now: () => number };

  export function real(): Source {
    return { now: () => Date.now() };
  }
}
