export namespace Clock {
  export type Source = {
    now: () => number;
    sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  };

  // A sleep ends when its signal aborts, so a stopped run leaves no timer
  // holding the process open.
  const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
    new Promise((resolve) => {
      if (signal?.aborted) return resolve();
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      signal?.addEventListener("abort", done, { once: true });
    });

  export function real(): Source {
    return { now: () => Date.now(), sleep };
  }
}
