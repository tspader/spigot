import type { Clock } from "./clock";

export namespace Schedule {
  export type Timers = { set: (ms: number, fn: () => void) => () => void };

  export const timers = (): Timers => ({
    set: (ms, fn) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
  });

  export type Deps = {
    clock: Clock.Source;
    timers: Timers;
    signal: AbortSignal;
  };

  export type Options = { stagger: number; cap: number };

  export const defaults: Options = { stagger: 2_000, cap: 6 * 3_600_000 };

  export type Job<T> = { name: string; every: number; run: () => Promise<T> };

  export type Events<T> = {
    done: (name: string, value: T, ms: number) => void;
    failed: (
      name: string,
      error: unknown,
      failures: number,
      wait: number | null,
    ) => void;
  };

  // Backs off from the job's own interval, so the cap never shortens it.
  const backoff = (every: number, failures: number, cap: number) =>
    Math.max(every, Math.min(cap, every * 2 ** failures));

  function rest(d: Deps, ms: number): Promise<boolean> {
    return new Promise((resolve) => {
      if (d.signal.aborted) return resolve(false);
      const stop = () => {
        cancel();
        resolve(false);
      };
      const cancel = d.timers.set(ms, () => {
        d.signal.removeEventListener("abort", stop);
        resolve(true);
      });
      d.signal.addEventListener("abort", stop, { once: true });
    });
  }

  type Next = (failures: number) => number | null;

  type Got<T> = { ok: true; value: T } | { ok: false; error: unknown };

  // The next wait starts when a run settles, so a job never overlaps itself.
  async function cycle<T>(
    job: Job<T>,
    d: Deps,
    on: Events<T>,
    first: number,
    next: Next,
  ): Promise<void> {
    const state: { failures: number; wait: number | null } = {
      failures: 0,
      wait: first,
    };
    while (state.wait !== null && (await rest(d, state.wait))) {
      const start = d.clock.now();
      const got = await Promise.resolve()
        .then(job.run)
        .then(
          (value): Got<T> => ({ ok: true, value }),
          (error: unknown): Got<T> => ({ ok: false, error }),
        );
      state.failures = got.ok ? 0 : state.failures + 1;
      state.wait = next(state.failures);
      if (got.ok) on.done(job.name, got.value, d.clock.now() - start);
      else on.failed(job.name, got.error, state.failures, state.wait);
    }
  }

  // A job on its own, its first run after `first`.
  export const one = <T>(
    job: Job<T>,
    d: Deps,
    on: Events<T>,
    first: number,
    o: Options = defaults,
  ): Promise<void> =>
    cycle(job, d, on, first, (failures) => backoff(job.every, failures, o.cap));

  const all = <T>(
    jobs: Job<T>[],
    d: Deps,
    on: Events<T>,
    o: Options,
    next: (job: Job<T>) => Next,
  ): Promise<void> =>
    Promise.all(
      jobs.map((job, i) => cycle(job, d, on, i * o.stagger, next(job))),
    ).then(() => undefined);

  // Settles once the signal aborts and every run in progress has settled.
  export const every = <T>(
    jobs: Job<T>[],
    d: Deps,
    on: Events<T>,
    o: Options = defaults,
  ): Promise<void> =>
    all(
      jobs,
      d,
      on,
      o,
      (job) => (failures) => backoff(job.every, failures, o.cap),
    );

  export const once = <T>(
    jobs: Job<T>[],
    d: Deps,
    on: Events<T>,
    o: Options = defaults,
  ): Promise<void> => all(jobs, d, on, o, () => () => null);
}
