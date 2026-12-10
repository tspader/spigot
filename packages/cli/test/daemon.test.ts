import { afterAll, expect } from "bun:test";
import fs from "fs";
import path from "path";
import { build } from "@spader/zargs";
import type { Clock } from "@spigot/core/clock";
import { Issue } from "@spigot/providers/github/issue/issue";
import type { Run } from "@spigot/core/run";
import type { Schedule } from "@spigot/core/schedule";
import { Store } from "@spigot/core/store";
import { Testing as Core } from "@spigot/core/testing";
import { Fake } from "@spigot/providers/testing";
import { Daemon } from "../src/commands/daemon";
import { Config } from "../src/config";
import { Render } from "../src/render";
import { Testing } from "./testing";

type Source = { token?: string; interval?: number; broken?: true };

type Sources = Record<string, Source>;

type Test = {
  name: string;
  argv: string[];
  sources: Sources;
  // The config saved while the daemon waits, or one that does not parse.
  reload?: Sources | "bad";
  stop?: "mid-run";
  expect: {
    log: string[];
    waits: number[];
    gates: number;
    threads: Record<string, number[]>;
  };
};

const user = { id: 9, login: "U", type: "User" };

const server: Fake.Github = {
  issues: [1, 2].map((number) => ({
    number,
    updated_at: `2026-01-01T00:00:0${number}Z`,
    title: "A",
    body: "B",
    user,
    created_at: "2026-01-01T00:00:00Z",
    state: "open",
    labels: [],
  })),
  comments: [
    {
      id: 10,
      updated_at: "2026-01-02T00:00:00Z",
      issue_url: "https://x/repos/o/r/issues/1",
      body: "C",
      user,
      created_at: "2026-01-02T00:00:00Z",
    },
  ],
};

const synced = (
  name: string,
  threads: number,
  messages: number,
  end: Run.Summary["end"] = "done",
) => `${Render.synced(name, { threads, messages, end })} (0s)`;

const refused =
  "<broken>/repos/o/r/issues?state=all&sort=updated&direction=asc&per_page=100&page=1 failed: status 404";

const held = [1, 2];

const root = path.join(Testing.tmp, "daemon");

afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const tests: Test[] = [
  {
    name: "once syncs every source and exits",
    argv: ["--once"],
    sources: { g: {}, h: {} },
    expect: {
      log: [synced("g", 2, 1), synced("h", 2, 1)],
      waits: [0, 2000],
      gates: 1,
      threads: { g: held, h: held },
    },
  },
  {
    name: "once logs a failing source and syncs the rest",
    argv: ["--once"],
    sources: { g: {}, b: { broken: true } },
    expect: {
      log: [synced("g", 2, 1), `error b: GET ${refused}`],
      waits: [0, 2000],
      gates: 2,
      threads: { g: held, b: [] },
    },
  },
  {
    name: "sources sharing a token share one gate",
    argv: ["--once"],
    sources: { g: { token: "t" }, h: { token: "t" } },
    expect: {
      log: [synced("g", 2, 1), synced("h", 2, 1)],
      waits: [0, 2000],
      gates: 1,
      threads: { g: held, h: held },
    },
  },
  {
    name: "sources with their own tokens get their own gates",
    argv: ["--once"],
    sources: { g: { token: "t" }, h: { token: "u" } },
    expect: {
      log: [synced("g", 2, 1), synced("h", 2, 1)],
      waits: [0, 2000],
      gates: 2,
      threads: { g: held, h: held },
    },
  },
  {
    name: "each source runs, then waits its own interval until stopped",
    argv: [],
    sources: { g: {}, h: { interval: 60 } },
    expect: {
      log: [
        "syncing g every 900s, h every 60s (dir: <dir>)",
        synced("g", 2, 1),
        synced("h", 2, 1),
      ],
      waits: [0, 2000, 60_000, 900_000],
      gates: 1,
      threads: { g: held, h: held },
    },
  },
  {
    name: "a failing source backs off while the others keep going",
    argv: [],
    sources: { g: {}, b: { broken: true } },
    expect: {
      log: [
        "syncing g every 900s, b every 900s (dir: <dir>)",
        synced("g", 2, 1),
        `error b: GET ${refused} (failure 1, next try in 1800s)`,
      ],
      waits: [0, 2000, 900_000, 1_800_000],
      gates: 2,
      threads: { g: held, b: [] },
    },
  },
  {
    name: "a stop lets the run in progress end at a page and exits 0",
    argv: [],
    sources: { g: {} },
    stop: "mid-run",
    expect: {
      log: ["syncing g every 900s (dir: <dir>)", synced("g", 2, 0, "stopped")],
      waits: [0],
      gates: 1,
      threads: { g: [1, 2] },
    },
  },
  {
    name: "a source added to the config starts syncing",
    argv: [],
    sources: { g: {} },
    reload: { g: {}, h: {} },
    expect: {
      log: [
        "syncing g every 900s (dir: <dir>)",
        synced("g", 2, 1),
        "config reloaded: syncing h every 900s",
        synced("h", 2, 1),
      ],
      waits: [0, 0, 900_000, 900_000],
      gates: 1,
      threads: { g: held, h: held },
    },
  },
  {
    name: "a source dropped from the config stops",
    argv: [],
    sources: { g: {}, h: {} },
    reload: { g: {} },
    expect: {
      log: [
        "syncing g every 900s, h every 900s (dir: <dir>)",
        synced("g", 2, 1),
        synced("h", 2, 1),
        "config reloaded: dropped h",
      ],
      waits: [0, 2000, 900_000, 900_000],
      gates: 1,
      threads: { g: held, h: held },
    },
  },
  {
    name: "a source whose entry changed starts again",
    argv: [],
    sources: { g: {} },
    reload: { g: { interval: 60 } },
    expect: {
      log: [
        "syncing g every 900s (dir: <dir>)",
        synced("g", 2, 1),
        "config reloaded: syncing g every 60s",
        synced("g", 0, 0),
      ],
      waits: [0, 0, 60_000, 900_000],
      gates: 1,
      threads: { g: held },
    },
  },
  {
    name: "a config that does not parse is logged and changes nothing",
    argv: [],
    sources: { g: {} },
    reload: "bad",
    expect: {
      log: [
        "syncing g every 900s (dir: <dir>)",
        synced("g", 2, 1),
        "error config not reloaded: bad",
      ],
      waits: [0, 900_000],
      gates: 1,
      threads: { g: held },
    },
  },
  {
    name: "no sources",
    argv: [],
    sources: {},
    expect: {
      log: ["no sources in the config"],
      waits: [],
      gates: 0,
      threads: {},
    },
  },
];

// Fires the first runs, which wait at most a stagger, at once, and holds
// every later wait, an interval of a minute or more. `held(n)` settles once
// n waits have been held.
function timers() {
  const waits: number[] = [];
  const state = { live: 0, held: 0 };
  const wanted: { n: number; resolve: () => void }[] = [];
  const settle = () => {
    for (const w of wanted.filter((w) => state.held >= w.n)) w.resolve();
  };
  const set: Schedule.Timers["set"] = (ms, fn) => {
    waits.push(ms);
    if (ms < 60_000) {
      const timer = setTimeout(fn, 0);
      return () => clearTimeout(timer);
    }
    state.live += 1;
    state.held += 1;
    settle();
    return () => {
      state.live -= 1;
    };
  };
  const held = (n: number) =>
    new Promise<void>((resolve) => {
      wanted.push({ n, resolve });
      settle();
    });
  return { timers: { set }, waits, held, live: () => state.live };
}

// The sources a reload starts: those it adds and those whose entry changed.
const started = (before: Sources, after: Sources | "bad" | undefined) =>
  after === undefined || after === "bad"
    ? 0
    : Object.entries(after).filter(
        ([name, s]) => JSON.stringify(before[name]) !== JSON.stringify(s),
      ).length;

Testing.each("spigot-daemon", tests, async (it) => {
  const dir = path.join(root, it.name.replaceAll(" ", "-"));
  fs.rmSync(dir, { recursive: true, force: true });
  const fake = Fake.github(server);
  const broken = Bun.serve({
    port: 0,
    fetch: () => new Response(null, { status: 404 }),
  });
  const halt = new AbortController();
  const clock: Clock.Source = {
    now: () => Core.epoch,
    sleep: async () => {
      if (it.stop === "mid-run") halt.abort();
    },
  };
  const run = {
    ...Core.deps(halt.signal),
    http: { ...Core.http, timeout: 10_000 },
    clock,
  };
  const names = [
    ...new Set([
      ...Object.keys(it.sources),
      ...(it.reload === undefined || it.reload === "bad"
        ? []
        : Object.keys(it.reload)),
    ]),
  ];
  const t = timers();
  const lines: string[] = [];
  const configure = (sources: Sources): Config => ({
    dir,
    daemon: { interval: 900 },
    sources: Object.fromEntries(
      Object.entries(sources).map(([name, s]) => [
        name,
        {
          name,
          provider: Issue.provider(),
          config: {
            repo: "o/r",
            api: s.broken === undefined ? fake.url : broken.url.origin,
            token: s.token,
          },
          index: Config.index(dir),
          file: Config.store(dir, name),
          interval: s.interval,
        },
      ]),
    ),
  });
  const watched = { change: () => {} };
  const d: Daemon.Deps = {
    config: configure(it.sources),
    load: () => {
      if (it.reload === "bad") throw new Error("bad");
      return configure(it.reload ?? it.sources);
    },
    watch: (change) => {
      watched.change = change;
      return () => {
        watched.change = () => {};
      };
    },
    clock,
    run,
    timers: t.timers,
    log: {
      info: (line) => lines.push(line),
      error: (line) => lines.push(`error ${line}`),
    },
  };
  const done = build(Daemon.def(d)).parseAsync(it.argv);
  const first = Object.keys(it.sources).length;
  await Promise.race([done, t.held(first)]);
  if (it.argv.length === 0 && it.stop === undefined)
    expect(fs.existsSync(Daemon.mark(dir))).toBe(true);
  if (it.reload !== undefined) {
    watched.change();
    await Promise.race([done, t.held(first + started(it.sources, it.reload))]);
  }
  halt.abort();
  await done;
  expect(fs.existsSync(Daemon.mark(dir))).toBe(false);
  fake.stop();
  broken.stop(true);
  expect(process.exitCode).toBeUndefined();
  expect(
    lines
      .map((line) =>
        line.replaceAll(dir, "<dir>").replaceAll(broken.url.origin, "<broken>"),
      )
      .toSorted(),
  ).toEqual(it.expect.log.toSorted());
  expect(t.waits.toSorted((a, b) => a - b)).toEqual(it.expect.waits);
  expect(t.live()).toBe(0);
  expect(run.gates.size).toBe(it.expect.gates);
  if (names.length === 0) return;
  const db = Store.read(Config.index(dir));
  expect(
    Object.fromEntries(
      names.map((name) => [name, Core.ids(Store.find(db, name), "threads")]),
    ),
  ).toEqual(it.expect.threads);
  db.close();
});
