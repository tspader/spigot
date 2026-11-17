import { expect } from "bun:test";
import type { Clock } from "../src/clock";
import { Schedule } from "../src/schedule";
import { Testing } from "./testing";

type Job = { name: string; every: number; takes: number; fails?: number[] };

type Test = {
  name: string;
  mode: "every" | "once";
  jobs: Job[];
  stop?: number;
  until: number;
  expect: { log: string[]; pending: number };
};

type Timer = { at: number; seq: number; fn: () => void; live: boolean };

// Time moves only when advanced, firing due timers in order and letting
// every promise they start settle before the next one fires.
function world() {
  const state = { now: 0, seq: 0 };
  const queue: Timer[] = [];
  const timers: Schedule.Timers = {
    set: (ms, fn) => {
      state.seq += 1;
      const timer = { at: state.now + ms, seq: state.seq, fn, live: true };
      queue.push(timer);
      return () => {
        timer.live = false;
      };
    },
  };
  const clock: Clock.Source = {
    now: () => state.now,
    sleep: (ms) => new Promise((resolve) => timers.set(ms, resolve)),
  };
  const idle = () => new Promise<void>((resolve) => setImmediate(resolve));
  const live = () => queue.filter((t) => t.live);
  async function advance(to: number): Promise<void> {
    while (true) {
      await idle();
      const due = live()
        .filter((t) => t.at <= to)
        .sort((a, b) => a.at - b.at || a.seq - b.seq)[0];
      if (due === undefined) break;
      due.live = false;
      state.now = due.at;
      due.fn();
    }
    state.now = to;
  }
  return { clock, timers, advance, pending: () => live().length };
}

const o: Schedule.Options = { stagger: 5, cap: 400 };

const tests: Test[] = [
  {
    name: "the first run happens at start",
    mode: "every",
    jobs: [{ name: "g", every: 100, takes: 10 }],
    until: 10,
    expect: { log: ["0 g start", "10 g done 10"], pending: 1 },
  },
  {
    name: "the next run waits an interval after the last one finishes",
    mode: "every",
    jobs: [{ name: "g", every: 100, takes: 30 }],
    until: 300,
    expect: {
      log: [
        "0 g start",
        "30 g done 30",
        "130 g start",
        "160 g done 30",
        "260 g start",
        "290 g done 30",
      ],
      pending: 1,
    },
  },
  {
    name: "a slow source never overlaps itself",
    mode: "every",
    jobs: [{ name: "g", every: 10, takes: 50 }],
    until: 130,
    expect: {
      log: [
        "0 g start",
        "50 g done 50",
        "60 g start",
        "110 g done 50",
        "120 g start",
      ],
      pending: 1,
    },
  },
  {
    name: "two sources run concurrently",
    mode: "every",
    jobs: [
      { name: "g", every: 1000, takes: 100 },
      { name: "h", every: 1000, takes: 100 },
    ],
    until: 200,
    expect: {
      log: ["0 g start", "5 h start", "100 g done 100", "105 h done 100"],
      pending: 2,
    },
  },
  {
    name: "backoff grows on consecutive failures up to the cap",
    mode: "every",
    jobs: [{ name: "g", every: 100, takes: 0, fails: [1, 2, 3, 4] }],
    until: 1400,
    expect: {
      log: [
        "0 g start",
        "0 g failed 1 200",
        "200 g start",
        "200 g failed 2 400",
        "600 g start",
        "600 g failed 3 400",
        "1000 g start",
        "1000 g failed 4 400",
        "1400 g start",
        "1400 g done 0",
      ],
      pending: 1,
    },
  },
  {
    name: "backoff resets after a success",
    mode: "every",
    jobs: [{ name: "g", every: 100, takes: 0, fails: [1, 2, 4] }],
    until: 900,
    expect: {
      log: [
        "0 g start",
        "0 g failed 1 200",
        "200 g start",
        "200 g failed 2 400",
        "600 g start",
        "600 g done 0",
        "700 g start",
        "700 g failed 1 200",
        "900 g start",
        "900 g done 0",
      ],
      pending: 1,
    },
  },
  {
    name: "the cap never shortens a longer interval",
    mode: "every",
    jobs: [{ name: "g", every: 1000, takes: 0, fails: [1] }],
    until: 1000,
    expect: {
      log: ["0 g start", "0 g failed 1 1000", "1000 g start", "1000 g done 0"],
      pending: 1,
    },
  },
  {
    name: "a failing source does not delay another",
    mode: "every",
    jobs: [
      { name: "g", every: 100, takes: 0, fails: [1, 2, 3] },
      { name: "h", every: 100, takes: 10 },
    ],
    until: 230,
    expect: {
      log: [
        "0 g start",
        "0 g failed 1 200",
        "5 h start",
        "15 h done 10",
        "115 h start",
        "125 h done 10",
        "200 g start",
        "200 g failed 2 400",
        "225 h start",
      ],
      pending: 2,
    },
  },
  {
    name: "stop cancels timers and waits for running sources",
    mode: "every",
    jobs: [
      { name: "g", every: 100, takes: 100 },
      { name: "h", every: 50, takes: 10 },
    ],
    stop: 30,
    until: 500,
    expect: {
      log: [
        "0 g start",
        "5 h start",
        "15 h done 10",
        "30 stop",
        "100 g done 100",
        "100 settled",
      ],
      pending: 0,
    },
  },
  {
    name: "stop before a source's first run",
    mode: "every",
    jobs: [
      { name: "g", every: 100, takes: 50 },
      { name: "h", every: 100, takes: 50 },
    ],
    stop: 2,
    until: 500,
    expect: {
      log: ["0 g start", "2 stop", "50 g done 50", "50 settled"],
      pending: 0,
    },
  },
  {
    name: "once runs each source once and returns",
    mode: "once",
    jobs: [
      { name: "g", every: 100, takes: 10 },
      { name: "h", every: 100, takes: 20 },
    ],
    until: 1000,
    expect: {
      log: [
        "0 g start",
        "5 h start",
        "10 g done 10",
        "25 h done 20",
        "25 settled",
      ],
      pending: 0,
    },
  },
  {
    name: "once reports a failure without a retry",
    mode: "once",
    jobs: [
      { name: "g", every: 100, takes: 0, fails: [1] },
      { name: "h", every: 100, takes: 10 },
    ],
    until: 1000,
    expect: {
      log: [
        "0 g start",
        "0 g failed 1 null",
        "5 h start",
        "15 h done 10",
        "15 settled",
      ],
      pending: 0,
    },
  },
];

Testing.each("schedule", tests, async (it) => {
  const w = world();
  const halt = new AbortController();
  const log: string[] = [];
  const note = (line: string) => log.push(`${w.clock.now()} ${line}`);
  if (it.stop !== undefined)
    w.timers.set(it.stop, () => {
      note("stop");
      halt.abort();
    });
  const jobs = it.jobs.map((job): Schedule.Job<number> => {
    const runs = { n: 0 };
    return {
      name: job.name,
      every: job.every,
      run: () => {
        runs.n += 1;
        const n = runs.n;
        note(`${job.name} start`);
        return w.clock.sleep(job.takes).then(() => {
          if (job.fails?.includes(n)) throw new Error(`${job.name} ${n}`);
          return n;
        });
      },
    };
  });
  const on: Schedule.Events<number> = {
    done: (name, _, ms) => note(`${name} done ${ms}`),
    failed: (name, _, failures, wait) =>
      note(`${name} failed ${failures} ${wait}`),
  };
  const d = { clock: w.clock, timers: w.timers, signal: halt.signal };
  void Schedule[it.mode](jobs, d, on, o).then(() => note("settled"));
  await w.advance(it.until);
  expect(log).toEqual(it.expect.log);
  expect(w.pending()).toBe(it.expect.pending);
});
