import { expect } from "bun:test";
import { Fail } from "../src/fail";
import { Search } from "../src/search";
import { Store } from "../src/store";
import { Testing } from "./testing";

const { thread, message } = Testing;

type Since = {
  name: string;
  since: string;
  expect: { date?: string; error?: Fail.Kind };
};

const sinces: Since[] = [
  { name: "a year", since: "2024", expect: { date: "2024-01-01" } },
  { name: "a month", since: "2024-06", expect: { date: "2024-06-01" } },
  { name: "a day", since: "2024-06-15", expect: { date: "2024-06-15" } },
  { name: "days back", since: "30d", expect: { date: "2025-12-02" } },
  { name: "weeks back", since: "2w", expect: { date: "2025-12-18" } },
  { name: "months are 30 days", since: "6m", expect: { date: "2025-07-05" } },
  { name: "years are 365 days", since: "2y", expect: { date: "2024-01-02" } },
  { name: "a unit is required", since: "30", expect: { error: "bad-since" } },
  { name: "words", since: "A", expect: { error: "bad-since" } },
];

Testing.each("Search.since", sinces, async (it) => {
  const { value, error } = await Testing.outcome(
    () => Search.since(it.since, Testing.epoch),
    Fail.Error,
  );
  expect(error?.kind).toBe(it.expect.error);
  expect(value).toBe(
    it.expect.date === undefined ? undefined : Date.parse(it.expect.date),
  );
});

type Query = { name: string; raw: string; expect: string };

const queries: Query[] = [
  {
    name: "lowercase operators are raised",
    raw: "a or b and not c",
    expect: "a OR b AND NOT c",
  },
  { name: "near is raised", raw: "near(a b, 5)", expect: "NEAR(a b, 5)" },
  { name: "quoted text is left alone", raw: '"a or b"', expect: '"a or b"' },
];

Testing.each("Search.query", queries, (it) => {
  expect(Search.query(it.raw)).toBe(it.expect);
});

type Seed = Record<string, Partial<Store.Rows>>;

function corpus(seed: Seed) {
  const db = Store.open(":memory:");
  for (const [name, rows] of Object.entries(seed))
    Testing.scope(rows, name, db);
  return db;
}

type Key = [string, number | null];

const sorted = (keys: Key[]): Key[] =>
  keys.toSorted((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

type Threads = {
  name: string;
  seed: Seed;
  options?: Partial<Search.ThreadOptions>;
  expect: {
    rows?: Key[];
    order?: Key[];
    total?: number;
    first?: Partial<Search.Head>;
    error?: Fail.Kind;
  };
};

const base: Search.ThreadOptions = {
  query: "A",
  limit: 20,
  sort: "top",
  min: 0,
  gone: false,
  bots: false,
};

const bot = { id: 1, name: "N", bot: 1 };

const threads: Threads[] = [
  {
    name: "titles, text, and links match",
    seed: {
      a: {
        threads: [
          thread({ id: 1, title: "A" }),
          thread({ id: 2, text: "A" }),
          thread({ id: 3, link: "https://A.example" }),
          thread({ id: 4, title: "B" }),
        ],
      },
    },
    expect: {
      rows: [
        ["a", 1],
        ["a", 2],
        ["a", 3],
      ],
      total: 3,
    },
  },
  {
    name: "a row names its container and author and counts its replies",
    seed: {
      a: {
        containers: [{ id: 1, name: "S" }],
        authors: [{ id: 1, name: "N", bot: 0 }],
        threads: [thread({ id: 1, container: 1, author: 1, title: "A" })],
        messages: [
          message({ id: 1, thread: 1 }),
          message({ id: 2, thread: 1 }),
        ],
      },
    },
    expect: {
      first: { source: "a", id: 1, container: "S", by: "N", replies: 2 },
    },
  },
  {
    name: "a match outside the title carries a snippet",
    seed: { a: { threads: [thread({ id: 1, title: "T", text: "x A y" })] } },
    expect: { first: { snippet: "x «A» y" } },
  },
  {
    name: "a match in the title alone has no snippet",
    seed: { a: { threads: [thread({ id: 1, title: "A", text: "x" })] } },
    expect: { first: { snippet: null } },
  },
  {
    name: "gone threads are hidden",
    seed: { a: { threads: [thread({ id: 1, title: "A", gone: 1 })] } },
    expect: { rows: [] },
  },
  {
    name: "gone threads are shown on request",
    seed: { a: { threads: [thread({ id: 1, title: "A", gone: 1 })] } },
    options: { gone: true },
    expect: { rows: [["a", 1]] },
  },
  {
    name: "threads started by bots are hidden",
    seed: {
      a: {
        authors: [bot],
        threads: [thread({ id: 1, title: "A", author: 1 })],
      },
    },
    expect: { rows: [] },
  },
  {
    name: "threads started by bots are shown on request",
    seed: {
      a: {
        authors: [bot],
        threads: [thread({ id: 1, title: "A", author: 1 })],
      },
    },
    options: { bots: true },
    expect: { rows: [["a", 1]] },
  },
  {
    name: "since compares the thread's own time",
    seed: {
      a: {
        threads: [
          thread({ id: 1, title: "A", time: 10 }),
          thread({ id: 2, title: "A", time: 30 }),
        ],
      },
    },
    options: { since: 20 },
    expect: { rows: [["a", 2]] },
  },
  {
    name: "a thread without a time starts at its first message",
    seed: {
      a: {
        threads: [thread({ id: 1, title: "A" }), thread({ id: 2, title: "A" })],
        messages: [
          message({ id: 1, thread: 1, time: 30 }),
          message({ id: 2, thread: 1, time: 40 }),
          message({ id: 3, thread: 2, time: 10 }),
          message({ id: 4, thread: 2, time: 40 }),
        ],
      },
    },
    options: { since: 20 },
    expect: { rows: [["a", 1]] },
  },
  {
    name: "top puts the highest score first",
    seed: {
      a: {
        threads: [
          thread({ id: 1, title: "A", score: 1 }),
          thread({ id: 2, title: "A", score: 3 }),
          thread({ id: 3, title: "A", score: 2 }),
        ],
      },
    },
    expect: {
      order: [
        ["a", 2],
        ["a", 3],
        ["a", 1],
      ],
    },
  },
  {
    name: "new puts the newest first",
    seed: {
      a: {
        threads: [
          thread({ id: 1, title: "A", time: 1 }),
          thread({ id: 2, title: "A", time: 3 }),
          thread({ id: 3, title: "A", time: 2 }),
        ],
      },
    },
    options: { sort: "new" },
    expect: {
      order: [
        ["a", 2],
        ["a", 3],
        ["a", 1],
      ],
    },
  },
  {
    name: "min leaves out lower and missing scores",
    seed: {
      a: {
        threads: [
          thread({ id: 1, title: "A", score: 1 }),
          thread({ id: 2, title: "A", score: 2 }),
          thread({ id: 3, title: "A" }),
        ],
      },
    },
    options: { min: 2 },
    expect: { rows: [["a", 2]] },
  },
  {
    name: "limit cuts the rows but not the total",
    seed: {
      a: {
        threads: [
          thread({ id: 1, title: "A", score: 2 }),
          thread({ id: 2, title: "A", score: 1 }),
        ],
      },
    },
    options: { limit: 1 },
    expect: { order: [["a", 1]], total: 2 },
  },
  {
    name: "sources merge under one order and keep their names",
    seed: {
      a: { threads: [thread({ id: 1, title: "A", score: 1 })] },
      b: { threads: [thread({ id: 1, title: "A", score: 2 })] },
    },
    expect: {
      order: [
        ["b", 1],
        ["a", 1],
      ],
      total: 2,
    },
  },
  {
    name: "sources narrows the search to the named ones",
    seed: {
      a: { threads: [thread({ id: 1, title: "A" })] },
      b: { threads: [thread({ id: 1, title: "A" })] },
    },
    options: { sources: ["b"] },
    expect: { rows: [["b", 1]], total: 1 },
  },
  {
    name: "a query fts5 cannot parse",
    seed: { a: {} },
    options: { query: '"' },
    expect: { error: "bad-query" },
  },
];

Testing.each("Search.threads", threads, async (it) => {
  const { value, error } = await Testing.outcome(
    () => Search.threads(corpus(it.seed), { ...base, ...it.options }),
    Fail.Error,
  );
  expect(error?.kind).toBe(it.expect.error);
  if (value === undefined) return;
  const e = it.expect;
  const keys = value.rows.map((row): Key => [row.source, row.id]);
  if (e.rows !== undefined) expect(sorted(keys)).toEqual(sorted(e.rows));
  if (e.order !== undefined) expect(keys).toEqual(e.order);
  if (e.total !== undefined) expect(value.total).toBe(e.total);
  if (e.first !== undefined) expect(value.rows[0]).toMatchObject(e.first);
});

type Group = [...Key, number[]];

type Messages = {
  name: string;
  seed: Seed;
  options?: Partial<Search.MessageOptions>;
  expect: {
    groups?: Group[];
    order?: Key[];
    total?: number;
    threads?: number;
    first?: { head?: Partial<Search.Head> | null; total?: number };
  };
};

const options: Search.MessageOptions = {
  query: "A",
  limit: 20,
  sort: "top",
  gone: false,
  bots: false,
};

const hit = (id: number, thread: number | null, extra = {}) =>
  message({ id, thread, text: "A", ...extra });

const four = [
  hit(1, 1, { time: 4 }),
  hit(2, 1, { time: 3 }),
  hit(3, 1, { time: 2 }),
  hit(4, 1, { time: 1 }),
];

const messages: Messages[] = [
  {
    name: "hits group under their thread",
    seed: { a: { messages: [hit(1, 1), hit(2, 1), hit(3, 2)] } },
    expect: {
      groups: [
        ["a", 1, [1, 2]],
        ["a", 2, [3]],
      ],
      total: 3,
      threads: 2,
    },
  },
  {
    name: "a group carries its thread",
    seed: {
      a: { threads: [thread({ id: 1, title: "T" })], messages: [hit(1, 1)] },
    },
    expect: { first: { head: { source: "a", id: 1, title: "T" } } },
  },
  {
    name: "a hit whose thread is not held groups without a head",
    seed: { a: { messages: [hit(1, 9), hit(2, null)] } },
    expect: {
      groups: [
        ["a", 9, [1]],
        ["a", null, [2]],
      ],
      first: { head: null },
    },
  },
  {
    name: "a group shows three hits and counts the rest",
    seed: { a: { messages: four } },
    options: { sort: "new" },
    expect: { groups: [["a", 1, [1, 2, 3]]], first: { total: 4 }, total: 4 },
  },
  {
    name: "in keeps one thread and lifts the cap",
    seed: { a: { messages: [...four, hit(5, 2)] } },
    options: { in: { source: "a", thread: 1 } },
    expect: { groups: [["a", 1, [1, 2, 3, 4]]], total: 4 },
  },
  {
    name: "gone messages are hidden",
    seed: { a: { messages: [hit(1, 1, { gone: 1 })] } },
    expect: { groups: [] },
  },
  {
    name: "gone messages are shown on request",
    seed: { a: { messages: [hit(1, 1, { gone: 1 })] } },
    options: { gone: true },
    expect: { groups: [["a", 1, [1]]] },
  },
  {
    name: "messages written by bots are hidden",
    seed: { a: { authors: [bot], messages: [hit(1, 1, { author: 1 })] } },
    expect: { groups: [] },
  },
  {
    name: "messages written by bots are shown on request",
    seed: { a: { authors: [bot], messages: [hit(1, 1, { author: 1 })] } },
    options: { bots: true },
    expect: { groups: [["a", 1, [1]]] },
  },
  {
    name: "since leaves out older messages",
    seed: {
      a: { messages: [hit(1, 1, { time: 10 }), hit(2, 2, { time: 30 })] },
    },
    options: { since: 20 },
    expect: { groups: [["a", 2, [2]]] },
  },
  {
    name: "top puts the most replied first",
    seed: {
      a: {
        messages: [
          hit(1, 1),
          hit(2, 2, { kids: "[5,6]" }),
          hit(3, 3, { kids: "[7]" }),
        ],
      },
    },
    expect: {
      order: [
        ["a", 2],
        ["a", 3],
        ["a", 1],
      ],
    },
  },
  {
    name: "new puts the newest first",
    seed: {
      a: {
        messages: [
          hit(1, 1, { time: 1 }),
          hit(2, 2, { time: 3 }),
          hit(3, 3, { time: 2 }),
        ],
      },
    },
    options: { sort: "new" },
    expect: {
      order: [
        ["a", 2],
        ["a", 3],
        ["a", 1],
      ],
    },
  },
  {
    name: "sources merge under one order and keep their names",
    seed: {
      a: { messages: [hit(1, 1, { time: 1 })] },
      b: { messages: [hit(1, 1, { time: 2 })] },
    },
    options: { sort: "new" },
    expect: {
      order: [
        ["b", 1],
        ["a", 1],
      ],
      total: 2,
      threads: 2,
    },
  },
  {
    name: "sources narrows the search to the named ones",
    seed: { a: { messages: [hit(1, 1)] }, b: { messages: [hit(1, 1)] } },
    options: { sources: ["b"] },
    expect: { groups: [["b", 1, [1]]], total: 1 },
  },
];

Testing.each("Search.messages", messages, (it) => {
  const value = Search.messages(corpus(it.seed), {
    ...options,
    ...it.options,
  });
  const e = it.expect;
  const keys = value.groups.map((g): Key => [g.source, g.thread]);
  const groups = value.groups.map(
    (g): Group => [g.source, g.thread, g.hits.map((h) => h.id).toSorted()],
  );
  if (e.groups !== undefined)
    expect(groups.toSorted((a, b) => (a[1] ?? 0) - (b[1] ?? 0))).toEqual(
      e.groups.toSorted((a, b) => (a[1] ?? 0) - (b[1] ?? 0)),
    );
  if (e.order !== undefined) expect(keys).toEqual(e.order);
  if (e.total !== undefined) expect(value.total).toBe(e.total);
  if (e.threads !== undefined) expect(value.threads).toBe(e.threads);
  if (e.first !== undefined) expect(value.groups[0]).toMatchObject(e.first);
});
