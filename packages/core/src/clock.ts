export namespace Clock {
  export type Source = {
    now: () => number;
    sleep: (ms: number) => Promise<void>;
  };

  export function real(): Source {
    return { now: () => Date.now(), sleep: (ms) => Bun.sleep(ms) };
  }
}
