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

type Test = {
  name: string;
  argv: string[];
  sources: Record<string, Source>;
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

// Fires the first runs at once and holds every later timer, settling `full`
// once each source has scheduled its next run.
function timers(n: number) {
  const waits: number[] = [];
  const state = { live: 0 };
  const full = Promise.withResolvers<void>();
  const set: Schedule.Timers["set"] = (ms, fn) => {
    waits.push(ms);
    if (waits.length <= n) {
      const timer = setTimeout(fn, 0);
      return () => clearTimeout(timer);
    }
    state.live += 1;
    if (waits.length === 2 * n) full.resolve();
    return () => {
      state.live -= 1;
    };
  };
  return { timers: { set }, waits, full: full.promise, live: () => state.live };
}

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
  const names = Object.keys(it.sources);
  const t = timers(names.length);
  const lines: string[] = [];
  const config: Config = {
    dir,
    daemon: { interval: 900 },
    sources: Object.fromEntries(
      Object.entries(it.sources).map(([name, s]) => [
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
  };
  const d: Daemon.Deps = {
    config,
    clock,
    run,
    timers: t.timers,
    log: {
      info: (line) => lines.push(line),
      error: (line) => lines.push(`error ${line}`),
    },
  };
  const done = build(Daemon.def(d)).parseAsync(it.argv);
  await Promise.race([done, t.full]);
  halt.abort();
  await done;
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
