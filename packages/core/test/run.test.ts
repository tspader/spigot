import { afterAll, expect } from "bun:test";
import fs from "fs";
import path from "path";
import { z } from "zod";
import { Fail } from "../src/fail";
import { Keep } from "../src/keep";
import { Provider } from "../src/provider";
import { Run } from "../src/run";
import { State } from "../src/state";
import { Store } from "../src/store";
import { Testing } from "./testing";

const { thread, message } = Testing;

const dir = path.join(Testing.tmp, "run");

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const Config = z.object({ url: z.string() });
type Config = z.infer<typeof Config>;

type Fault = "throw" | "fetch";

// Fetches numbered pages until the server has no more, emitting each before
// moving its cursor, and keeps each page to replay.
async function crawl(ctx: Provider.Ctx<Config>, fault?: Fault) {
  const at = Number(State.get(ctx.db, "next") ?? "0");
  const page = (await ctx.http.json({
    url: `${ctx.config.url}/${at}`,
  })) as Store.Batch | null;
  if (page === null) {
    if (fault === "throw") throw new Error("F");
    return;
  }
  ctx.emit(page);
  ctx.db.transaction(() => {
    Keep.put(ctx.db, [{ kind: "page", id: at, body: page }]);
    State.set(ctx.db, "next", String(at + 1));
  })();
  return crawl(ctx, fault);
}

const pager = (o: { replay?: boolean; fault?: Fault } = {}) =>
  Provider.define<Config>({
    name: "pager",
    config: Config,
    pace: Testing.open,
    run: (ctx) => crawl(ctx, o.fault),
    ...(o.replay === false
      ? {}
      : {
          replay: async (ctx) => {
            for (const entries of Keep.pages(ctx.db, 1))
              for (const entry of entries) ctx.emit(entry.body as Store.Batch);
          },
        }),
  });

type Served = Testing.Fake & { pages: Record<string, Store.Batch[]> };

// Serves /<source>/<n> as page n of that source, and null past the last one,
// or a 404 where asked to fail.
function serve(fault?: Fault): Served {
  const hits: string[] = [];
  const pages: Record<string, Store.Batch[]> = {};
  const server = Bun.serve({
    port: 0,
    fetch(req) {
      const route = new URL(req.url).pathname;
      hits.push(route);
      const [, name, n] = route.split("/");
      const page = pages[name!]?.[Number(n)];
      if (page === undefined && fault === "fetch")
        return new Response(null, { status: 404 });
      return Response.json(page ?? null);
    },
  });
  return {
    url: server.url.origin,
    hits,
    pages,
    stop: () => server.stop(true),
  };
}

const source = (
  here: string,
  provider: Provider.Any,
  url: string,
  name = "a",
): Run.Source => ({
  name,
  provider,
  config: { url: `${url}/${name}` },
  index: path.join(here, "index.sqlite"),
  file: path.join(here, `${name}.sqlite`),
});

const fresh = (name: string) => {
  const here = path.join(dir, name.replaceAll(" ", "-"));
  fs.rmSync(here, { recursive: true, force: true });
  return here;
};

// Each database removes its write-ahead log when its last handle closes.
const unclosed = (here: string) =>
  fs.readdirSync(here).filter((file) => file.endsWith("-wal"));

const stopping = (stop?: number) => {
  const halt = new AbortController();
  const state = { emitted: 0 };
  return {
    d: Testing.deps(halt.signal),
    on: {
      emit: () => {
        state.emitted += 1;
        if (state.emitted === stop) halt.abort();
      },
    },
  };
};

const held = (here: string, name = "a") => {
  const db = Store.read(path.join(here, "index.sqlite"));
  const at = Store.find(db, name);
  const rows = {
    threads: Testing.ids(at, "threads"),
    messages: Testing.ids(at, "messages"),
  };
  db.close();
  return rows;
};

const failure = (error: Error | undefined) =>
  error instanceof Fail.Error ? error.kind : error?.message;

const p0: Store.Batch = {
  authors: [{ id: 1, name: "A", bot: 0 }],
  threads: [thread({ id: 1, author: 1 }), thread({ id: 2 })],
  messages: [message({ id: 10, thread: 1 })],
};
const p1: Store.Batch = {
  threads: [thread({ id: 2 }), thread({ id: "3" })],
  messages: [message({ id: 10, thread: 1 }), message({ id: 11, thread: 2 })],
};
const p2: Store.Batch = { messages: [message({ id: 12, thread: "3" })] };

type Once = {
  name: string;
  runs: { pages: Store.Batch[]; stop?: number }[];
  fault?: Fault;
  expect: {
    summaries: Run.Summary[];
    error?: string;
    threads: Store.Id[];
    messages: Store.Id[];
    hits: string[];
  };
};

const done = (threads: number, messages: number): Run.Summary => ({
  threads,
  messages,
  end: "done",
});

const stopped = (threads: number, messages: number): Run.Summary => ({
  threads,
  messages,
  end: "stopped",
});

const onces: Once[] = [
  {
    name: "a run counts the new rows it writes and is done",
    runs: [{ pages: [p0, p1, p2] }],
    expect: {
      summaries: [done(3, 3)],
      threads: [1, 2, "3"],
      messages: [10, 11, 12],
      hits: ["/a/0", "/a/1", "/a/2", "/a/3"],
    },
  },
  {
    name: "a run with nothing to fetch is done with nothing written",
    runs: [{ pages: [] }],
    expect: {
      summaries: [done(0, 0)],
      threads: [],
      messages: [],
      hits: ["/a/0"],
    },
  },
  {
    name: "a later run goes on from the provider's cursor",
    runs: [{ pages: [p0] }, { pages: [p0, p1] }],
    expect: {
      summaries: [done(2, 1), done(1, 1)],
      threads: [1, 2, "3"],
      messages: [10, 11],
      hits: ["/a/0", "/a/1", "/a/1", "/a/2"],
    },
  },
  {
    name: "a stopped run ends stopped and keeps what it wrote",
    runs: [{ pages: [p0, p1, p2], stop: 1 }],
    expect: {
      summaries: [stopped(2, 1)],
      threads: [1, 2],
      messages: [10],
      hits: ["/a/0"],
    },
  },
  {
    name: "a stopped run is taken up where it stopped",
    runs: [{ pages: [p0, p1, p2], stop: 2 }, { pages: [p0, p1, p2] }],
    expect: {
      summaries: [stopped(3, 2), done(0, 1)],
      threads: [1, 2, "3"],
      messages: [10, 11, 12],
      hits: ["/a/0", "/a/1", "/a/2", "/a/3"],
    },
  },
  {
    name: "a provider that throws passes it on and keeps what it wrote",
    runs: [{ pages: [p0] }],
    fault: "throw",
    expect: {
      summaries: [],
      error: "F",
      threads: [1, 2],
      messages: [10],
      hits: ["/a/0", "/a/1"],
    },
  },
  {
    name: "a failed fetch is passed on and not taken for a stop",
    runs: [{ pages: [p0] }],
    fault: "fetch",
    expect: {
      summaries: [],
      error: "http",
      threads: [1, 2],
      messages: [10],
      hits: ["/a/0", "/a/1"],
    },
  },
];

Testing.each("Run.once", onces, async (it) => {
  const here = fresh(it.name);
  const fake = serve(it.fault);
  const a = source(here, pager({ fault: it.fault }), fake.url);
  const runs = async () => {
    const summaries: Run.Summary[] = [];
    for (const run of it.runs) {
      fake.pages.a = run.pages;
      const { d, on } = stopping(run.stop);
      const { value, error } = await Testing.outcome(
        () => Run.once(a, d, on),
        Error,
      );
      if (error !== undefined) return { summaries, error: failure(error) };
      summaries.push(value!);
    }
    return { summaries };
  };
  const got = await runs().finally(fake.stop);
  expect(unclosed(here)).toEqual([]);
  expect({ ...got, ...held(here), hits: fake.hits }).toEqual(it.expect);
});

type Note = {
  name: string;
  runs: { stop?: number; fault?: Fault }[];
  expect: Store.Sync & { failing: boolean };
};

const notes: Note[] = [
  {
    name: "a run that catches up notes when and what it wrote",
    runs: [{}],
    expect: {
      synced: Testing.epoch,
      threads: 3,
      messages: 2,
      failed: null,
      error: null,
      failing: false,
    },
  },
  {
    name: "a run that fails notes when and why, and is failing",
    runs: [{ fault: "throw" }],
    expect: {
      synced: null,
      threads: null,
      messages: null,
      failed: Testing.epoch,
      error: "F",
      failing: true,
    },
  },
  {
    name: "a stopped run notes nothing",
    runs: [{ stop: 1 }],
    expect: {
      synced: null,
      threads: null,
      messages: null,
      failed: null,
      error: null,
      failing: false,
    },
  },
  {
    name: "a run that catches up after a failure is no longer failing",
    runs: [{ fault: "throw" }, {}],
    expect: {
      synced: Testing.epoch + 1,
      threads: 0,
      messages: 0,
      failed: Testing.epoch,
      error: "F",
      failing: false,
    },
  },
];

Testing.each("Run.once notes", notes, async (it) => {
  const here = fresh(it.name);
  const fake = serve();
  fake.pages.a = [p0, p1];
  const at = { now: Testing.epoch };
  for (const run of it.runs) {
    const a = source(here, pager({ fault: run.fault }), fake.url);
    const { d, on } = stopping(run.stop);
    const clock = { ...d.clock, now: () => at.now };
    await Run.once(a, { ...d, clock }, on).catch(() => undefined);
    at.now += 1;
  }
  fake.stop();
  const db = Store.read(path.join(here, "index.sqlite"));
  const sync = Store.sync(Store.find(db, "a"));
  db.close();
  expect({ ...sync, failing: Store.failing(sync) }).toEqual(it.expect);
});

type Replay = {
  name: string;
  pages: Store.Batch[];
  stray?: Store.Batch;
  replay?: boolean;
  expect: {
    summary?: Run.Summary;
    error?: string;
    threads: Store.Id[];
    messages: Store.Id[];
    hits: number;
  };
};

const replays: Replay[] = [
  {
    name: "replay clears the source and emits what was kept",
    pages: [p0, p1, p2],
    stray: { threads: [thread({ id: 9 })], messages: [message({ id: 9 })] },
    expect: {
      summary: done(3, 3),
      threads: [1, 2, "3"],
      messages: [10, 11, 12],
      hits: 0,
    },
  },
  {
    name: "replay of a source with nothing kept leaves it empty",
    pages: [],
    stray: { threads: [thread({ id: 9 })] },
    expect: { summary: done(0, 0), threads: [], messages: [], hits: 0 },
  },
  {
    name: "a provider without a replay cannot replay and leaves the index",
    pages: [p0],
    stray: { threads: [thread({ id: 9 })] },
    replay: false,
    expect: { error: "no-replay", threads: [1, 2, 9], messages: [10], hits: 0 },
  },
];

Testing.each("Run.replay", replays, async (it) => {
  const here = fresh(it.name);
  const fake = serve();
  fake.pages.a = it.pages;
  const a = source(here, pager({ replay: it.replay }), fake.url);
  const replay = async () => {
    await Run.once(a, Testing.deps());
    const db = Store.open(a.index);
    Store.write(Store.find(db, "a"), it.stray ?? {});
    db.close();
    const sent = fake.hits.length;
    const { value, error } = await Testing.outcome(
      () => Run.replay(a, Testing.deps()),
      Fail.Error,
    );
    return {
      summary: value,
      error: error?.kind,
      hits: fake.hits.length - sent,
    };
  };
  const got = await replay().finally(fake.stop);
  expect(unclosed(here)).toEqual([]);
  expect({ ...got, ...held(here) }).toEqual({
    summary: undefined,
    error: undefined,
    ...it.expect,
  });
});

type Shared = {
  name: string;
  act: "none" | "replay" | "again";
  expect: {
    summaries: Run.Summary[];
    a: Store.Id[];
    b: Store.Id[];
    hits: string[];
  };
};

const pa: Store.Batch = { threads: [thread({ id: 1 }), thread({ id: 2 })] };
const pb: Store.Batch = { threads: [thread({ id: 1 }), thread({ id: "1" })] };

const shares: Shared[] = [
  {
    name: "two sources on one index each count and keep their own rows",
    act: "none",
    expect: {
      summaries: [done(2, 0), done(2, 0)],
      a: [1, 2],
      b: [1, "1"],
      hits: ["/a/0", "/a/1", "/b/0", "/b/1"],
    },
  },
  {
    name: "a replay of one source leaves the other's rows",
    act: "replay",
    expect: {
      summaries: [done(2, 0), done(2, 0), done(2, 0)],
      a: [1, 2],
      b: [1, "1"],
      hits: ["/a/0", "/a/1", "/b/0", "/b/1"],
    },
  },
  {
    name: "each source keeps its own cursor",
    act: "again",
    expect: {
      summaries: [done(2, 0), done(2, 0), done(0, 0)],
      a: [1, 2],
      b: [1, "1"],
      hits: ["/a/0", "/a/1", "/b/0", "/b/1", "/a/1"],
    },
  },
];

Testing.each("Run sources", shares, async (it) => {
  const here = fresh(it.name);
  const fake = serve();
  fake.pages.a = [pa];
  fake.pages.b = [pb];
  const provider = pager();
  const a = source(here, provider, fake.url, "a");
  const b = source(here, provider, fake.url, "b");
  const acts = {
    none: async () => [],
    replay: async () => [await Run.replay(a, Testing.deps())],
    again: async () => [await Run.once(a, Testing.deps())],
  };
  const runs = async () => [
    await Run.once(a, Testing.deps()),
    await Run.once(b, Testing.deps()),
    ...(await acts[it.act]()),
  ];
  const summaries = await runs().finally(fake.stop);
  expect(unclosed(here)).toEqual([]);
  expect({
    summaries,
    a: held(here, "a").threads,
    b: held(here, "b").threads,
    hits: fake.hits,
  }).toEqual(it.expect);
});
