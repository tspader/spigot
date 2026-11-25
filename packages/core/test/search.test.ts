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

type Key = [string, Store.Id | null];

const sorted = <T>(keys: T[]): T[] =>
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
  bots: false,
  hidden: false,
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
    name: "lowercase operators work as operators",
    seed: {
      a: {
        threads: [
          thread({ id: 1, title: "B" }),
          thread({ id: 2, title: "C" }),
          thread({ id: 3, title: "D" }),
        ],
      },
    },
    options: { query: "B or C" },
    expect: {
      rows: [
        ["a", 1],
        ["a", 2],
      ],
    },
  },
  {
    name: "a row names its source, container, and author and counts its messages",
    seed: {
      a: {
        containers: [{ id: 1, name: "S" }],
        authors: [{ id: 1, name: "N", bot: 0 }],
        threads: [
          thread({ id: 1, container: 1, author: 1, title: "A", link: "L" }),
        ],
        messages: [
          message({ id: 1, thread: 1 }),
          message({ id: 2, thread: 1 }),
        ],
      },
    },
    expect: {
      first: {
        source: "a",
        id: 1,
        container: "S",
        by: "N",
        link: "L",
        replies: 2,
      },
    },
  },
  {
    name: "a string id comes back as a string",
    seed: { a: { threads: [thread({ id: "304/B C", title: "A" })] } },
    expect: { rows: [["a", "304/B C"]] },
  },
  {
    name: "a match outside the title carries a snippet",
    seed: { a: { threads: [thread({ id: 1, title: "T", text: "x A y" })] } },
    expect: { first: { snippet: Testing.line("x «A» y") } },
  },
  {
    name: "a match in the title alone has no snippet",
    seed: { a: { threads: [thread({ id: 1, title: "A", text: "x" })] } },
    expect: { first: { snippet: null } },
  },
  {
    name: "threads started by bots are hidden",
    seed: {
      a: {
        authors: [bot],
        threads: [thread({ id: 1, title: "A", author: 1 })],
      },
    },
    expect: { rows: [], total: 0 },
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
    expect: { rows: [["a", 2]], total: 1 },
  },
  {
    name: "until stops short of its own moment, where since starts",
    seed: {
      a: {
        threads: [
          thread({ id: 1, title: "A", time: 10 }),
          thread({ id: 2, title: "A", time: 20 }),
          thread({ id: 3, title: "A", time: 30 }),
        ],
      },
    },
    options: { since: 10, until: 30 },
    expect: {
      rows: [
        ["a", 1],
        ["a", 2],
      ],
      total: 2,
    },
  },
  {
    name: "a row carries what its source says of it",
    seed: {
      a: {
        threads: [thread({ id: 1, title: "A" }), thread({ id: 2, title: "A" })],
        facts: [{ thread: 1, score: 7, hidden: 0, deleted: 0 }],
      },
    },
    options: { sort: "new" },
    expect: {
      order: [
        ["a", 2],
        ["a", 1],
      ],
      first: { score: null, hidden: 0, deleted: 0 },
    },
  },
  {
    name: "threads their source hides or has deleted are left out",
    seed: {
      a: {
        threads: [
          thread({ id: 1, title: "A" }),
          thread({ id: 2, title: "A" }),
          thread({ id: 3, title: "A" }),
        ],
        facts: [
          { thread: 2, hidden: 1 },
          { thread: 3, deleted: 1 },
        ],
      },
    },
    expect: { rows: [["a", 1]], total: 1 },
  },
  {
    name: "hidden and deleted threads are shown on request, and say so",
    seed: {
      a: {
        threads: [thread({ id: 1, title: "A" })],
        facts: [{ thread: 1, hidden: 1, deleted: 1 }],
      },
    },
    options: { hidden: true },
    expect: { rows: [["a", 1]], first: { hidden: 1, deleted: 1 } },
  },
  {
    name: "min leaves out threads scored lower, and those with no score",
    seed: {
      a: {
        threads: [
          thread({ id: 1, title: "A" }),
          thread({ id: 2, title: "A" }),
          thread({ id: 3, title: "A" }),
        ],
        facts: [
          { thread: 1, score: 4 },
          { thread: 2, score: 5 },
        ],
      },
    },
    options: { min: 5 },
    expect: { rows: [["a", 2]], total: 1, first: { score: 5 } },
  },
  {
    name: "a min of nothing keeps threads with no score",
    seed: {
      a: {
        threads: [thread({ id: 1, title: "A" }), thread({ id: 2, title: "A" })],
        facts: [{ thread: 1, score: -2 }],
      },
    },
    options: { min: 0 },
    expect: { rows: [["a", 2]], total: 1 },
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
    expect: { rows: [["a", 1]], first: { time: 30 } },
  },
  {
    name: "top puts the most messages first",
    seed: {
      a: {
        threads: [
          thread({ id: 1, title: "A" }),
          thread({ id: 2, title: "A" }),
          thread({ id: 3, title: "A" }),
        ],
        messages: [
          message({ id: 1, thread: 1 }),
          message({ id: 2, thread: 2 }),
          message({ id: 3, thread: 2 }),
          message({ id: 4, thread: 2 }),
          message({ id: 5, thread: 3 }),
          message({ id: 6, thread: 3 }),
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
    name: "top breaks ties by newest",
    seed: {
      a: {
        threads: [
          thread({ id: 1, title: "A", time: 2 }),
          thread({ id: 2, title: "A", time: 1 }),
        ],
      },
    },
    expect: {
      order: [
        ["a", 1],
        ["a", 2],
      ],
    },
  },
  {
    name: "top puts the highest score first, whatever the messages",
    seed: {
      a: {
        threads: [
          thread({ id: 1, title: "A" }),
          thread({ id: 2, title: "A" }),
          thread({ id: 3, title: "A" }),
        ],
        messages: [
          message({ id: 1, thread: 1 }),
          message({ id: 2, thread: 1 }),
          message({ id: 3, thread: 1 }),
        ],
        facts: [
          { thread: 1, score: 1 },
          { thread: 2, score: 9 },
          { thread: 3, score: 5 },
        ],
      },
    },
    expect: {
      order: [
        ["a", 2],
        ["a", 3],
        ["a", 1],
      ],
      first: { score: 9, replies: 0 },
    },
  },
  {
    name: "top ranks a thread with no score by its messages, among scores",
    seed: {
      a: {
        threads: [thread({ id: 1, title: "A" })],
        facts: [{ thread: 1, score: 2 }],
      },
      b: {
        threads: [thread({ id: 1, title: "A" }), thread({ id: 2, title: "A" })],
        messages: [
          message({ id: 1, thread: 1 }),
          message({ id: 2, thread: 1 }),
          message({ id: 3, thread: 1 }),
          message({ id: 4, thread: 2 }),
        ],
      },
    },
    expect: {
      order: [
        ["b", 1],
        ["a", 1],
        ["b", 2],
      ],
    },
  },
  {
    name: "new puts the newest first, dating a thread by its first message",
    seed: {
      a: {
        threads: [
          thread({ id: 1, title: "A", time: 1 }),
          thread({ id: 2, title: "A", time: 3 }),
          thread({ id: 3, title: "A" }),
        ],
        messages: [message({ id: 1, thread: 3, time: 2 })],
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
    name: "rank puts the best match first",
    seed: {
      a: {
        threads: [
          thread({ id: 1, title: "B", text: "A B C D E F G H", time: 2 }),
          thread({ id: 2, title: "A", text: "A A", time: 1 }),
          thread({ id: 3, title: "B" }),
        ],
        messages: [message({ id: 1, thread: 1 })],
      },
    },
    options: { sort: "rank" },
    expect: {
      order: [
        ["a", 2],
        ["a", 1],
      ],
    },
  },
  {
    name: "limit cuts the rows but not the total",
    seed: {
      a: {
        threads: [
          thread({ id: 1, title: "A", time: 2 }),
          thread({ id: 2, title: "A", time: 1 }),
        ],
      },
    },
    options: { limit: 1 },
    expect: { order: [["a", 1]], total: 2 },
  },
  {
    name: "sources merge under one order and keep their names",
    seed: {
      a: { threads: [thread({ id: 1, title: "A", time: 1 })] },
      b: { threads: [thread({ id: 1, title: "A", time: 2 })] },
    },
    options: { sort: "new" },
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
      c: { threads: [thread({ id: 1, title: "A" })] },
    },
    options: { sources: ["b", "c"] },
    expect: {
      rows: [
        ["b", 1],
        ["c", 1],
      ],
      total: 2,
    },
  },
  {
    name: "a source this index does not hold",
    seed: { a: {} },
    options: { sources: ["z"] },
    expect: { error: "unsynced" },
  },
  {
    name: "a query fts5 cannot parse",
    seed: { a: {} },
    options: { query: '"' },
    expect: { error: "bad-query" },
  },
  {
    name: "a column the index does not have",
    seed: { a: {} },
    options: { query: "author:A" },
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

type Group = [...Key, Store.Id[]];

type Messages = {
  name: string;
  seed: Seed;
  options?: Partial<Search.MessageOptions>;
  expect: {
    groups?: Group[];
    order?: Key[];
    total?: number;
    threads?: number;
    first?: {
      head?: Partial<Search.Head> | null;
      total?: number;
      hits?: Partial<Search.Hit>[];
    };
    error?: Fail.Kind;
  };
};

const options: Search.MessageOptions = {
  query: "A",
  limit: 20,
  sort: "top",
  bots: false,
  hidden: false,
};

const hit = (
  id: Store.Id,
  thread: Store.Id | null,
  extra: Partial<Store.Message> = {},
) => message({ id, thread, text: "A", ...extra });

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
      a: {
        threads: [thread({ id: 1, title: "T", time: 5 })],
        messages: [hit(1, 1), message({ id: 2, thread: 1 })],
      },
    },
    expect: {
      first: {
        head: { source: "a", id: 1, title: "T", time: 5, replies: 2 },
      },
    },
  },
  {
    name: "a hit names its author",
    seed: {
      a: {
        authors: [{ id: 1, name: "N", bot: 0 }],
        messages: [hit(1, 1, { author: 1, time: 7 })],
      },
    },
    expect: {
      first: {
        hits: [{ id: 1, by: "N", time: 7, snippet: Testing.line("«A»") }],
      },
    },
  },
  {
    name: "a hit whose thread is not held groups without a head",
    seed: { a: { messages: [hit(1, 9), hit(2, null)] } },
    expect: {
      groups: [
        ["a", 9, [1]],
        ["a", null, [2]],
      ],
    },
  },
  {
    name: "a thread that is not held has no head",
    seed: { a: { messages: [hit(1, 9)] } },
    expect: { first: { head: null } },
  },
  {
    name: "string ids group and head like numbers",
    seed: {
      a: {
        threads: [thread({ id: "304/B C", title: "T" })],
        messages: [hit("x", "304/B C"), hit("y", "304/B C")],
      },
    },
    expect: {
      groups: [["a", "304/B C", ["x", "y"]]],
      first: { head: { id: "304/B C", title: "T" } },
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
    expect: { groups: [["a", 1, [1, 2, 3, 4]]], total: 4, threads: 1 },
  },
  {
    name: "in finds a thread by a string id",
    seed: {
      a: { messages: [hit(1, "304/B C"), hit(2, "304/B"), hit(3, 304)] },
    },
    options: { in: { source: "a", thread: "304/B C" } },
    expect: { groups: [["a", "304/B C", [1]]] },
  },
  {
    name: "in keeps to its own source",
    seed: { a: { messages: [hit(1, 1)] }, b: { messages: [hit(1, 1)] } },
    options: { in: { source: "b", thread: 1 } },
    expect: { groups: [["b", 1, [1]]] },
  },
  {
    name: "in a thread held only through its messages",
    seed: { a: { messages: [hit(1, 9), message({ id: 2, thread: 9 })] } },
    options: { in: { source: "a", thread: 9 } },
    expect: { groups: [["a", 9, [1]]] },
  },
  {
    name: "in a thread with no match",
    seed: { a: { threads: [thread({ id: 1 })], messages: [hit(1, 2)] } },
    options: { in: { source: "a", thread: 1 } },
    expect: { groups: [], total: 0, threads: 0 },
  },
  {
    name: "in a thread that is not there",
    seed: { a: { messages: [hit(1, 1)] } },
    options: { in: { source: "a", thread: 2 } },
    expect: { error: "not-found" },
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
    expect: { groups: [["a", 2, [2]]], total: 1 },
  },
  {
    name: "until leaves out messages from its own moment on",
    seed: {
      a: {
        messages: [
          hit(1, 1, { time: 10 }),
          hit(2, 2, { time: 20 }),
          hit(3, 3, { time: 30 }),
        ],
      },
    },
    options: { until: 20 },
    expect: { groups: [["a", 1, [1]]], total: 1 },
  },
  {
    name: "messages their source hides or has deleted are left out",
    seed: {
      a: {
        messages: [hit(1, 1), hit(2, 1), hit(3, 1)],
        facts: [
          { message: 2, hidden: 1 },
          { message: 3, deleted: 1 },
        ],
      },
    },
    expect: { groups: [["a", 1, [1]]], total: 1 },
  },
  {
    name: "hidden and deleted messages are shown on request, and say so",
    seed: {
      a: {
        messages: [hit(1, 1)],
        facts: [{ message: 1, hidden: 1, deleted: 1 }],
      },
    },
    options: { hidden: true },
    expect: {
      groups: [["a", 1, [1]]],
      first: { hits: [{ id: 1, hidden: 1, deleted: 1 }] },
    },
  },
  {
    name: "a group's thread carries its score",
    seed: {
      a: {
        threads: [thread({ id: 1 })],
        messages: [hit(1, 1)],
        facts: [{ thread: 1, score: 3 }],
      },
    },
    expect: { first: { head: { id: 1, score: 3, hidden: 0, deleted: 0 } } },
  },
  {
    name: "top puts the most direct replies first",
    seed: {
      a: {
        messages: [
          hit(1, 1),
          hit(2, 2),
          hit(3, 3),
          message({ id: 5, thread: 2, parent: 2 }),
          message({ id: 6, thread: 2, parent: 2 }),
          message({ id: 7, thread: 3, parent: 3 }),
          message({ id: 8, thread: 3, parent: 7 }),
          message({ id: 9, thread: 3, parent: 7 }),
        ],
      },
    },
    expect: {
      order: [
        ["a", 2],
        ["a", 3],
        ["a", 1],
      ],
      first: { hits: [{ id: 2, replies: 2 }] },
    },
  },
  {
    name: "replies are counted under every sort",
    seed: {
      a: {
        messages: [hit(1, 1), message({ id: 2, thread: 1, parent: 1 })],
      },
    },
    options: { sort: "new" },
    expect: { first: { hits: [{ id: 1, replies: 1 }] } },
  },
  {
    name: "the replies a source counts to a message stand over the ones held",
    seed: {
      a: {
        messages: [
          hit(1, 1, { time: 1 }),
          hit(2, 1, { time: 2 }),
          message({ id: 3, thread: 1, parent: 2 }),
          message({ id: 4, thread: 1, parent: 2 }),
        ],
        facts: [{ message: 1, replies: 7 }],
      },
    },
    expect: {
      first: {
        hits: [
          { id: 1, replies: 7 },
          { id: 2, replies: 2 },
        ],
      },
    },
  },
  {
    name: "and they do under every sort",
    seed: {
      a: {
        messages: [hit(1, 1), message({ id: 2, thread: 1, parent: 1 })],
        facts: [{ message: 1, replies: 0 }],
      },
    },
    options: { sort: "new" },
    expect: { first: { hits: [{ id: 1, replies: 0 }] } },
  },
  {
    name: "rank puts the best match first",
    seed: {
      a: {
        messages: [
          hit(1, 1, { text: "A A A", time: 1 }),
          hit(2, 2, { text: "A B C D E F G H", time: 2 }),
          message({ id: 3, thread: 3, text: "B" }),
        ],
      },
    },
    options: { sort: "rank" },
    expect: {
      order: [
        ["a", 1],
        ["a", 2],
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
    name: "limit cuts hits across groups but not the counts",
    seed: {
      a: {
        messages: [
          hit(1, 1, { time: 4 }),
          hit(2, 2, { time: 3 }),
          hit(3, 1, { time: 2 }),
          hit(4, 2, { time: 1 }),
        ],
      },
    },
    options: { sort: "new", limit: 3 },
    expect: {
      groups: [
        ["a", 1, [1, 3]],
        ["a", 2, [2]],
      ],
      total: 4,
      threads: 2,
    },
  },
  {
    name: "the same thread id in two sources is two groups",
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
  {
    name: "a query fts5 cannot parse",
    seed: { a: {} },
    options: { query: "A AND" },
    expect: { error: "bad-query" },
  },
];

Testing.each("Search.messages", messages, async (it) => {
  const { value, error } = await Testing.outcome(
    () => Search.messages(corpus(it.seed), { ...options, ...it.options }),
    Fail.Error,
  );
  expect(error?.kind).toBe(it.expect.error);
  if (value === undefined) return;
  const e = it.expect;
  const keys = value.groups.map((g): Key => [g.source, g.thread]);
  const groups = value.groups.map(
    (g): Group => [g.source, g.thread, sorted(g.hits.map((h) => h.id))],
  );
  if (e.groups !== undefined) expect(sorted(groups)).toEqual(sorted(e.groups));
  if (e.order !== undefined) expect(keys).toEqual(e.order);
  if (e.total !== undefined) expect(value.total).toBe(e.total);
  if (e.threads !== undefined) expect(value.threads).toBe(e.threads);
  if (e.first !== undefined) expect(value.groups[0]).toMatchObject(e.first);
});
