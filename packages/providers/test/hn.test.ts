import { expect } from "bun:test";
import type { Database } from "bun:sqlite";
import { Hn } from "../src/hn/hn";
import { Provider } from "@spigot/core/provider";
import { State } from "@spigot/core/state";
import { Store } from "@spigot/core/store";
import { Testing } from "@spigot/core/testing";
import { Fake } from "./testing";

const { thread, message, epoch } = Testing;

const day = 86_400;
const now = epoch / 1000;
const ms = now * 1000;

type Item = Record<string, unknown> & { id: number };

const story = (id: number, extra = {}): Item => ({
  id,
  type: "story",
  by: "A",
  time: now,
  title: `T${id}`,
  score: 1,
  descendants: 0,
  ...extra,
});

const comment = (id: number, parent: number, extra = {}): Item => ({
  id,
  type: "comment",
  by: "B",
  time: now,
  parent,
  text: `C${id}`,
  ...extra,
});

const A = { id: "A", name: "A", bot: 0 };
const B = { id: "B", name: "B", bot: 0 };

const head = (id: number) =>
  thread({ id, author: "A", time: ms, title: `T${id}` });

const reply = (id: number, parent: number, root: number | null) =>
  message({ id, thread: root, parent, author: "B", time: ms, text: `C${id}` });

// What HN says of a story and of a comment that are neither dead nor deleted.
const scored = (id: number, extra = {}): Store.Fact => ({
  thread: id,
  score: 1,
  hidden: 0,
  deleted: 0,
  ...extra,
});

const live = (id: number, extra = {}): Store.Fact => ({
  message: id,
  hidden: 0,
  deleted: 0,
  ...extra,
});

const row = (id: number, extra: Partial<Hn.Row> = {}): Hn.Row => ({
  id,
  type: null,
  time: null,
  root: null,
  ...extra,
});

const told = (id: number, extra: Partial<Hn.Row> = {}) =>
  row(id, { type: "story", time: now, root: id, ...extra });

const said = (id: number, root: number | null, extra: Partial<Hn.Row> = {}) =>
  row(id, { type: "comment", time: now, root, ...extra });

const byId = (items: (Item | null)[]) =>
  Object.fromEntries(
    items.filter((i) => i !== null).map((i) => [i.id, i as unknown]),
  );

const held = (db: Database) =>
  db.query<Hn.Row, []>("select * from items order by id").all();

function seed(db: Database, rows: Hn.Row[]): void {
  db.exec(Hn.tables);
  const put = db.query<unknown, Hn.Row>(
    `insert into items (id, type, time, root) values ($id, $type, $time, $root)`,
  );
  for (const r of rows) put.run(r);
}

type Configured = { name: string; config: unknown; expect: Hn.Config | null };

const configs: Configured[] = [
  {
    name: "nothing takes the defaults",
    config: {},
    expect: {
      api: "https://hacker-news.firebaseio.com/v0",
      from: 1,
      settle: 2,
    },
  },
  {
    name: "every key set",
    config: { api: "http://h", from: 40, settle: 0.5 },
    expect: { api: "http://h", from: 40, settle: 0.5 },
  },
  { name: "an unknown key", config: { refresh: 2 }, expect: null },
  { name: "from starts at one", config: { from: 0 }, expect: null },
  { name: "settle is not negative", config: { settle: -1 }, expect: null },
  { name: "api is a url", config: { api: "h" }, expect: null },
];

Testing.each("Hn.Config", configs, (it) => {
  const got = Hn.Config.safeParse(it.config);
  expect(got.success ? got.data : null).toEqual(it.expect);
});

type Linked = { name: string; at: Provider.Link; expect: string };

const links: Linked[] = [
  {
    name: "a story is its item page",
    at: { thread: 1 },
    expect: "https://news.ycombinator.com/item?id=1",
  },
  {
    name: "a comment is its own item page",
    at: { thread: 1, message: 9 },
    expect: "https://news.ycombinator.com/item?id=9",
  },
];

Testing.each("Hn link", links, (it) => {
  expect(Hn.provider().link!(Hn.Config.parse({}), it.at)).toBe(it.expect);
});

// One run over ids from the first item to the last, with gaps as ids the
// api has nothing for, two to a chunk so parents are found both inside a
// chunk and in the provider's table.
type Reading = {
  name: string;
  held?: Hn.Row[];
  items: Item[];
  expect: { rows: Partial<Store.Rows>; items: Hn.Row[] };
};

const readings: Reading[] = [
  {
    name: "a story becomes a thread, its author and its points",
    items: [
      story(1, {
        url: "https://u",
        text: "B<p>C",
        score: 5,
        descendants: 2,
      }),
    ],
    expect: {
      rows: {
        authors: [A],
        threads: [
          thread({
            id: 1,
            author: "A",
            time: ms,
            title: "T1",
            text: "B\n\nC",
            link: "https://u",
          }),
        ],
        facts: [scored(1, { score: 5 })],
      },
      items: [told(1)],
    },
  },
  {
    name: "an empty title, text or url is null",
    items: [story(1, { title: "", text: "", url: "" })],
    expect: {
      rows: {
        authors: [A],
        threads: [thread({ id: 1, author: "A", time: ms })],
        facts: [scored(1)],
      },
      items: [told(1)],
    },
  },
  {
    name: "a job is a thread",
    items: [
      {
        id: 1,
        type: "job",
        by: "A",
        time: now,
        title: "T1",
        url: "https://j",
        score: 1,
      },
    ],
    expect: {
      rows: {
        authors: [A],
        threads: [
          thread({
            id: 1,
            author: "A",
            time: ms,
            title: "T1",
            link: "https://j",
          }),
        ],
        facts: [scored(1)],
      },
      items: [told(1, { type: "job" })],
    },
  },
  {
    name: "a poll is a thread, and its options and replies are messages in it",
    items: [
      story(1, { type: "poll", parts: [2] }),
      { id: 2, type: "pollopt", by: "B", time: now, poll: 1, text: "C2" },
      comment(3, 1),
    ],
    expect: {
      rows: {
        authors: [A, B],
        threads: [head(1)],
        messages: [reply(2, 1, 1), reply(3, 1, 1)],
        facts: [scored(1), live(2), live(3)],
      },
      items: [
        told(1, { type: "poll" }),
        said(2, 1, { type: "pollopt" }),
        said(3, 1),
      ],
    },
  },
  {
    name: "a reply finds its story through a chain of parents",
    items: [
      story(1),
      comment(2, 1),
      comment(3, 2),
      comment(4, 3),
      comment(5, 1),
    ],
    expect: {
      rows: {
        authors: [A, B],
        threads: [head(1)],
        messages: [
          reply(2, 1, 1),
          reply(3, 2, 1),
          reply(4, 3, 1),
          reply(5, 1, 1),
        ],
        facts: [scored(1), live(2), live(3), live(4), live(5)],
      },
      items: [told(1), said(2, 1), said(3, 1), said(4, 1), said(5, 1)],
    },
  },
  {
    name: "a parent held from before is found in the provider's table",
    held: [told(1), said(2, 1), told(3, { root: null })],
    items: [comment(4, 2), comment(5, 3)],
    expect: {
      rows: {
        authors: [B],
        messages: [reply(4, 2, 1), reply(5, 3, 3)],
        facts: [live(4), live(5)],
      },
      items: [
        told(1),
        said(2, 1),
        told(3, { root: null }),
        said(4, 1),
        said(5, 3),
      ],
    },
  },
  {
    name: "a reply whose parent was never seen has no thread, nor do its replies",
    items: [comment(5, 2), comment(6, 5)],
    expect: {
      rows: {
        authors: [B],
        messages: [reply(5, 2, null), reply(6, 5, null)],
        facts: [live(5), live(6)],
      },
      items: [said(5, null), said(6, null)],
    },
  },
  {
    name: "an id the api has nothing for gets an empty row and emits nothing",
    items: [story(1), comment(3, 1), comment(4, 2)],
    expect: {
      rows: {
        authors: [A, B],
        threads: [head(1)],
        messages: [reply(3, 1, 1), reply(4, 2, null)],
        facts: [scored(1), live(3), live(4)],
      },
      items: [told(1), row(2), said(3, 1), said(4, null)],
    },
  },
  {
    name: "a deleted comment is a message with no author or text, and its replies keep their thread",
    items: [
      story(1),
      { id: 2, type: "comment", time: now, parent: 1, deleted: true },
      comment(3, 2),
    ],
    expect: {
      rows: {
        authors: [A, B],
        threads: [head(1)],
        messages: [
          message({ id: 2, thread: 1, parent: 1, time: ms }),
          reply(3, 2, 1),
        ],
        facts: [scored(1), live(2, { deleted: 1 }), live(3)],
      },
      items: [told(1), said(2, 1), said(3, 1)],
    },
  },
  {
    name: "a deleted story is a thread with nothing but its time",
    items: [{ id: 1, type: "story", time: now, deleted: true }, comment(2, 1)],
    expect: {
      rows: {
        authors: [B],
        threads: [thread({ id: 1, time: ms })],
        messages: [reply(2, 1, 1)],
        facts: [{ thread: 1, hidden: 0, deleted: 1 }, live(2)],
      },
      items: [told(1), said(2, 1)],
    },
  },
  {
    name: "dead items are emitted like any other and said to be hidden",
    items: [story(1, { dead: true }), comment(2, 1, { dead: true })],
    expect: {
      rows: {
        authors: [A, B],
        threads: [head(1)],
        messages: [reply(2, 1, 1)],
        facts: [scored(1, { hidden: 1 }), live(2, { hidden: 1 })],
      },
      items: [told(1), said(2, 1)],
    },
  },
  {
    name: "a reply read with its parent takes its place under it, and one read later has none yet",
    items: [story(1, { kids: [3, 2] }), comment(2, 1), comment(3, 1)],
    expect: {
      rows: {
        authors: [A, B],
        threads: [head(1)],
        messages: [reply(2, 1, 1), reply(3, 1, 1)],
        facts: [scored(1), live(2, { rank: 1 }), live(3)],
      },
      items: [told(1), said(2, 1), said(3, 1)],
    },
  },
];

Testing.each("Hn rows", readings, async (it) => {
  const ids = it.items.map((i) => i.id);
  const fake = Fake.hn({ items: byId(it.items), max: Math.max(...ids) });
  const provider = Hn.provider({ chunk: 2, concurrency: 2 });
  const config = Hn.Config.parse({ api: fake.url, from: Math.min(...ids) });
  const b = Testing.bench(provider, config);
  seed(b.ctx.db, it.held ?? []);
  await provider.run(b.ctx).finally(fake.stop);
  expect({ rows: Testing.dump(b.at), items: held(b.ctx.db) }).toEqual({
    rows: Testing.rows(it.expect.rows),
    items: it.expect.items,
  });
});

// One run per step, all on one provider file, one index and one clock.
// `hits` are the fake's requests for that run, in any order; `emitted` the
// ids of the rows in each batch emitted, so a repeat or a gap shows, and a
// batch of facts alone shows as empty. `set` changes or adds items on the
// server, and `wait` moves the clock that many days.
type Step = {
  set?: Record<number, Item | null>;
  max?: number;
  wait?: number;
  stop?: number;
  crash?: number;
  expect: {
    hits: (number | "max")[];
    emitted: number[][];
    head: number | null;
    settled: number | null;
    facts?: Store.Fact[];
  };
};

type Run = {
  name: string;
  items: (Item | null)[];
  config?: Partial<Hn.Config>;
  steps: Step[];
  rows?: Partial<Store.Rows>;
};

const old = (id: number, days: number, extra = {}) =>
  story(id, { time: now - days * day, ...extra });

const runs: Run[] = [
  {
    name: "a first run reads from `from` up to maxitem, a chunk at a time",
    items: [story(1), story(2), story(3), story(4), story(5)],
    config: { from: 2 },
    steps: [
      {
        expect: {
          hits: ["max", 2, 3, 4, 5],
          emitted: [
            [2, 3],
            [4, 5],
          ],
          head: 5,
          settled: null,
        },
      },
    ],
  },
  {
    name: "later runs ask only for ids past the head",
    items: [story(1), story(2), story(3)],
    steps: [
      {
        expect: {
          hits: ["max", 1, 2, 3],
          emitted: [[1, 2], [3]],
          head: 3,
          settled: null,
        },
      },
      { expect: { hits: ["max"], emitted: [], head: 3, settled: null } },
      {
        set: { 4: comment(4, 3), 5: comment(5, 4) },
        max: 5,
        expect: {
          hits: ["max", 4, 5],
          emitted: [[4, 5]],
          head: 5,
          settled: null,
        },
      },
    ],
    rows: { messages: [reply(4, 3, 3), reply(5, 4, 3)] },
  },
  {
    name: "a run stopped part-way resumes with no gap and nothing emitted twice",
    items: [story(1), comment(2, 1), comment(3, 2), comment(4, 3), story(5)],
    steps: [
      {
        stop: 1,
        expect: {
          hits: ["max", 1, 2],
          emitted: [[1, 2]],
          head: 2,
          settled: null,
        },
      },
      {
        stop: 1,
        expect: {
          hits: ["max", 3, 4],
          emitted: [[3, 4]],
          head: 4,
          settled: null,
        },
      },
      { expect: { hits: ["max", 5], emitted: [[5]], head: 5, settled: null } },
    ],
    rows: {
      threads: [head(1), head(5)],
      messages: [reply(2, 1, 1), reply(3, 2, 1), reply(4, 3, 1)],
    },
  },
  {
    name: "a run that dies in its emit keeps its cursor and reads that chunk again",
    items: [story(1), comment(2, 1), comment(3, 2), comment(4, 3), story(5)],
    steps: [
      {
        crash: 2,
        expect: {
          hits: ["max", 1, 2, 3, 4],
          emitted: [[1, 2]],
          head: 2,
          settled: null,
        },
      },
      {
        expect: {
          hits: ["max", 3, 4, 5],
          emitted: [[3, 4], [5]],
          head: 5,
          settled: null,
        },
      },
    ],
    rows: { messages: [reply(2, 1, 1), reply(3, 2, 1), reply(4, 3, 1)] },
  },
  {
    name: "the second read says what HN now says of each item and leaves its row alone",
    items: [story(1), comment(2, 1), story(3)],
    steps: [
      {
        expect: {
          hits: ["max", 1, 2, 3],
          emitted: [[1, 2], [3]],
          head: 3,
          settled: null,
          facts: [scored(1), scored(3), live(2)],
        },
      },
      {
        set: {
          1: story(1, { score: 50, descendants: 1, kids: [2], title: "X" }),
          2: comment(2, 1, { dead: true, text: "X", by: "X" }),
          3: { id: 3, type: "story", time: now, deleted: true },
        },
        wait: 3,
        expect: {
          hits: ["max", 1, 2, 3],
          emitted: [[], []],
          head: 3,
          settled: 3,
          facts: [
            scored(1, { score: 50 }),
            scored(3, { deleted: 1 }),
            live(2, { hidden: 1, rank: 0, replies: 0 }),
          ],
        },
      },
      {
        set: { 1: story(1, { score: 99 }) },
        wait: 30,
        expect: {
          hits: ["max"],
          emitted: [],
          head: 3,
          settled: 3,
          facts: [
            scored(1, { score: 50 }),
            scored(3, { deleted: 1 }),
            live(2, { hidden: 1, rank: 0, replies: 0 }),
          ],
        },
      },
    ],
    rows: {
      authors: [A, B],
      threads: [head(1), head(3)],
      messages: [reply(2, 1, 1)],
    },
  },
  {
    name: "the second read stops at the first item too young and goes on once it is old enough",
    items: [old(1, 3), old(2, 3), old(3, 1), old(4, 3)],
    steps: [
      {
        expect: {
          hits: ["max", 1, 2, 3, 4, 1, 2],
          emitted: [[1, 2], [3, 4], []],
          head: 4,
          settled: 2,
        },
      },
      {
        set: {
          1: old(1, 3, { score: 7 }),
          2: old(2, 3, { score: 7 }),
          3: old(3, 1, { score: 7 }),
          4: old(4, 3, { score: 7 }),
        },
        wait: 0.5,
        expect: {
          hits: ["max"],
          emitted: [],
          head: 4,
          settled: 2,
          facts: [scored(1), scored(2), scored(3), scored(4)],
        },
      },
      {
        wait: 0.5,
        expect: {
          hits: ["max", 3, 4],
          emitted: [[]],
          head: 4,
          settled: 4,
          facts: [
            scored(1),
            scored(2),
            scored(3, { score: 7 }),
            scored(4, { score: 7 }),
          ],
        },
      },
      {
        wait: 30,
        expect: { hits: ["max"], emitted: [], head: 4, settled: 4 },
      },
    ],
  },
  {
    name: "settle sets how old an item must be",
    items: [old(1, 3), old(2, 1)],
    config: { settle: 1 },
    steps: [
      {
        expect: {
          hits: ["max", 1, 2, 1, 2],
          emitted: [[1, 2], []],
          head: 2,
          settled: 2,
        },
      },
    ],
  },
  {
    name: "an id the api had nothing for is reread as old as the next item",
    items: [old(1, 3), null, old(3, 3), null],
    steps: [
      {
        expect: {
          hits: ["max", 1, 2, 3, 4, 1, 2, 3],
          emitted: [[1], [3], [], []],
          head: 4,
          settled: 3,
        },
      },
      {
        set: { 5: old(5, 3) },
        max: 5,
        expect: {
          hits: ["max", 5, 4, 5],
          emitted: [[5], []],
          head: 5,
          settled: 5,
        },
      },
    ],
  },
  {
    name: "an id the api had nothing for at first is indexed by its second read",
    items: [old(1, 0), null, old(3, 0)],
    steps: [
      {
        expect: {
          hits: ["max", 1, 2, 3],
          emitted: [[1], [3]],
          head: 3,
          settled: null,
        },
      },
      {
        wait: 3,
        set: { 2: old(2, 0) },
        expect: {
          hits: ["max", 1, 2, 3],
          emitted: [[2], []],
          head: 3,
          settled: 3,
          facts: [scored(1), scored(2), scored(3)],
        },
      },
      {
        wait: 3,
        expect: { hits: ["max"], emitted: [], head: 3, settled: 3 },
      },
    ],
  },
  {
    name: "the second read places every reply its parent lists, whenever it was read",
    items: [
      old(1, 3, { kids: [4, 2] }),
      comment(2, 1, { time: now - 3 * day }),
      old(3, 3),
      comment(4, 1, { time: now - 3 * day, kids: [5] }),
      comment(5, 4, { time: now - 3 * day }),
    ],
    steps: [
      {
        expect: {
          hits: ["max", 1, 2, 3, 4, 5, 1, 2, 3, 4, 5],
          emitted: [[1, 2], [3, 4], [5], [], [], []],
          head: 5,
          settled: 5,
          facts: [
            scored(1),
            scored(3),
            live(2, { rank: 1, replies: 0 }),
            live(4, { rank: 0, replies: 1 }),
            live(5, { rank: 0, replies: 0 }),
          ],
        },
      },
    ],
  },
];

const mark = (db: Database, key: string) => {
  const value = State.get(db, key);
  return value === null ? null : Number(value);
};

const ids = (batch: Store.Batch) =>
  [...(batch.threads ?? []), ...(batch.messages ?? [])]
    .map((r) => r.id as number)
    .toSorted((a, b) => a - b);

const pick = (rows: Store.Rows, like: Partial<Store.Rows> = {}) =>
  Object.fromEntries(
    Object.keys(like).map((t) => [t, rows[t as keyof Store.Rows]]),
  );

class Crash extends Error {}

Testing.each("Hn run", runs, async (it) => {
  const state: Fake.Hn = {
    items: byId(it.items),
    max: it.items.length,
  };
  const fake = Fake.hn(state);
  const provider = Hn.provider({ chunk: 2, concurrency: 2 });
  const config = Hn.Config.parse({ api: fake.url, ...it.config });
  const clock = Testing.clock();
  const db = Provider.open(":memory:");
  const at = Testing.scope();
  try {
    for (const step of it.steps) {
      Object.assign(state.items, step.set);
      state.max = step.max ?? state.max;
      await clock.sleep((step.wait ?? 0) * day * 1000);
      const b = Testing.bench(provider, config, { stop: step.stop });
      const batches: Store.Batch[] = [];
      const ctx: Provider.Ctx<Hn.Config> = {
        ...b.ctx,
        db,
        clock,
        emit: (batch) => {
          if (batches.length + 1 === step.crash) throw new Crash();
          Store.write(at, batch);
          batches.push(batch);
          b.ctx.emit(batch);
        },
      };
      const got = await Testing.outcome(() => provider.run(ctx), Crash);
      expect(got.error === undefined).toBe(step.crash === undefined);
      expect({
        hits: fake.hits.splice(0).toSorted(),
        emitted: batches.map(ids),
        head: mark(db, "head"),
        settled: mark(db, "settled"),
        ...(step.expect.facts === undefined
          ? {}
          : { facts: Testing.facts(at) }),
      }).toEqual({
        ...step.expect,
        hits: step.expect.hits.map(String).toSorted(),
      });
    }
    expect(pick(Testing.dump(at), it.rows)).toEqual(it.rows ?? {});
  } finally {
    fake.stop();
  }
});
