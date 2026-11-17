import { expect } from "bun:test";
import path from "path";
import { Fail } from "../src/fail";
import { Store } from "../src/store";
import { Testing } from "./testing";

const { thread, message } = Testing;

type Open = {
  name: string;
  open: (file: string) => unknown;
  file: string;
  expect: { error?: Fail.Kind };
};

const missing = path.join(Testing.tmp, "none.sqlite");

const opens: Open[] = [
  {
    name: "open refuses a missing file",
    open: Store.open,
    file: missing,
    expect: { error: "no-db" },
  },
  {
    name: "read refuses a missing file",
    open: Store.read,
    file: missing,
    expect: { error: "no-db" },
  },
  { name: "open memory", open: Store.open, file: ":memory:", expect: {} },
];

Testing.each("Store.open", opens, async (it) => {
  const { error } = await Testing.outcome(() => it.open(it.file), Fail.Error);
  expect(error?.kind).toBe(it.expect.error);
});

type Write = {
  name: string;
  writes: Partial<Store.Rows>[];
  expect: Partial<Store.Rows>;
};

const full: Store.Rows = {
  containers: [{ id: 1, name: "A" }],
  authors: [{ id: 1, name: "A", bot: 1 }],
  threads: [thread({ id: 1, container: 1, author: 1, title: "T" })],
  messages: [message({ id: 1, thread: 1, author: 1, text: "C" })],
};

const writes: Write[] = [
  { name: "every table takes rows", writes: [full], expect: full },
  {
    name: "a later write replaces the row",
    writes: [
      { authors: [{ id: 1, name: "A", bot: 0 }] },
      { authors: [{ id: 1, name: "B", bot: 1 }] },
    ],
    expect: { authors: [{ id: 1, name: "B", bot: 1 }] },
  },
  {
    name: "the last duplicate in one write wins",
    writes: [
      {
        authors: [
          { id: 1, name: "A", bot: 0 },
          { id: 1, name: "B", bot: 0 },
        ],
      },
    ],
    expect: { authors: [{ id: 1, name: "B", bot: 0 }] },
  },
  {
    name: "a message can move to another thread",
    writes: [
      { messages: [message({ id: 1, thread: 1 })] },
      { messages: [message({ id: 1, thread: 2 })] },
    ],
    expect: { messages: [message({ id: 1, thread: 2 })] },
  },
  {
    name: "references need no target",
    writes: [
      {
        threads: [thread({ id: 1, container: 9, author: 9 })],
        messages: [message({ id: 1, thread: 8, parent: 7, author: 9 })],
      },
    ],
    expect: {
      threads: [thread({ id: 1, container: 9, author: 9 })],
      messages: [message({ id: 1, thread: 8, parent: 7, author: 9 })],
    },
  },
];

Testing.each("Store.write", writes, (it) => {
  const db = Store.open(":memory:");
  for (const rows of it.writes) Store.write(db, Testing.rows(rows));
  expect(Testing.dump(db)).toEqual(Testing.rows(it.expect));
});

type Change = { name: string; again: Partial<Store.Rows>; expect: boolean };

const changes: Change[] = [
  { name: "an identical rewrite changes nothing", again: full, expect: false },
  {
    name: "a different rewrite changes the row",
    again: {
      threads: [thread({ id: 1, container: 1, author: 1, title: "U" })],
    },
    expect: true,
  },
];

Testing.each("Store.write changes", changes, (it) => {
  const db = Testing.db(full);
  const total = () =>
    db.query<{ n: number }, []>("select total_changes() as n").get()!.n;
  const before = total();
  Store.write(db, Testing.rows(it.again));
  expect(total() > before).toBe(it.expect);
});

type Fts = {
  name: string;
  before: Partial<Store.Rows>;
  after?: Partial<Store.Rows>;
  table: "threads_fts" | "messages_fts";
  query: string;
  expect: number[];
};

const text = (id: number, text: string) => message({ id, text });

const searches: Fts[] = [
  {
    name: "thread titles",
    before: {
      threads: [
        thread({ id: 1, title: "Rust A" }),
        thread({ id: 2, title: "B" }),
      ],
    },
    table: "threads_fts",
    query: "rust",
    expect: [1],
  },
  {
    name: "thread text",
    before: { threads: [thread({ id: 1, text: "Rust A" })] },
    table: "threads_fts",
    query: "rust",
    expect: [1],
  },
  {
    name: "thread links",
    before: { threads: [thread({ id: 1, link: "https://rust.example" })] },
    table: "threads_fts",
    query: "rust",
    expect: [1],
  },
  {
    name: "messages are stemmed",
    before: { messages: [text(2, "it keeps leaking")] },
    table: "messages_fts",
    query: "leak",
    expect: [2],
  },
  {
    name: "c++ is its own token",
    before: {
      threads: [
        thread({ id: 1, title: "C++ A" }),
        thread({ id: 2, title: "C A" }),
      ],
    },
    table: "threads_fts",
    query: '"c++"',
    expect: [1],
  },
  {
    name: "messages stay out of threads",
    before: { messages: [text(2, "E")] },
    table: "threads_fts",
    query: "E",
    expect: [],
  },
  {
    name: "a rewrite replaces the old text",
    before: { messages: [text(2, "G")] },
    after: { messages: [text(2, "H")] },
    table: "messages_fts",
    query: "G OR H",
    expect: [2],
  },
  {
    name: "a rewrite drops the old terms",
    before: { messages: [text(2, "G")] },
    after: { messages: [text(2, "H")] },
    table: "messages_fts",
    query: "G",
    expect: [],
  },
  {
    name: "a rewrite that keeps the text keeps it findable",
    before: { threads: [thread({ id: 1, title: "G", score: 1 })] },
    after: { threads: [thread({ id: 1, title: "G", score: 2 })] },
    table: "threads_fts",
    query: "G",
    expect: [1],
  },
];

Testing.each("Store.write search", searches, (it) => {
  const db = Testing.db(it.before);
  if (it.after !== undefined) Store.write(db, Testing.rows(it.after));
  for (const table of ["threads_fts", "messages_fts"])
    db.exec(
      `insert into ${table}(${table}, rank) values ('integrity-check', 1)`,
    );
  const ids = db
    .query<{ id: number }, [string]>(
      `select rowid as id from ${it.table} where ${it.table} match ? order by rowid`,
    )
    .all(it.query)
    .map((r) => r.id);
  expect(ids).toEqual(it.expect);
});

type Sweep = {
  name: string;
  rows: Partial<Store.Rows>;
  marks: Partial<Store.Rows>[];
  sweeps: number;
  expect: { swept: number; threads: number[]; messages: number[] };
};

const pair: Store.Rows = Testing.rows({
  threads: [thread({ id: 1 }), thread({ id: 2 })],
  messages: [message({ id: 1 }), message({ id: 2 })],
});

const sweeps: Sweep[] = [
  {
    name: "unmarked rows are flagged gone",
    rows: pair,
    marks: [{ threads: [thread({ id: 1 })], messages: [message({ id: 2 })] }],
    sweeps: 1,
    expect: { swept: 2, threads: [2], messages: [1] },
  },
  {
    name: "marks add up across calls",
    rows: pair,
    marks: [{ threads: pair.threads }, { messages: pair.messages }],
    sweeps: 1,
    expect: { swept: 0, threads: [], messages: [] },
  },
  {
    name: "a sweep forgets its marks",
    rows: pair,
    marks: [pair],
    sweeps: 2,
    expect: { swept: 4, threads: [1, 2], messages: [1, 2] },
  },
  {
    name: "rows already gone are not counted again",
    rows: { messages: [message({ id: 1, gone: 1 })] },
    marks: [],
    sweeps: 1,
    expect: { swept: 0, threads: [], messages: [1] },
  },
];

const gone = (rows: { id: number; gone: number }[]) =>
  rows.filter((r) => r.gone === 1).map((r) => r.id);

Testing.each("Store.sweep", sweeps, (it) => {
  const db = Testing.db(it.rows);
  for (const rows of it.marks) Store.mark(db, Testing.rows(rows));
  const swept = Array.from({ length: it.sweeps }, () => Store.sweep(db));
  const after = Testing.dump(db);
  expect({
    swept: swept.at(-1),
    threads: gone(after.threads),
    messages: gone(after.messages),
  }).toEqual(it.expect);
});

type Clear = { name: string; rows: Partial<Store.Rows> };

const clears: Clear[] = [{ name: "every derived row is dropped", rows: full }];

Testing.each("Store.clear", clears, (it) => {
  const db = Testing.db(it.rows);
  Store.clear(db);
  expect(Testing.dump(db)).toEqual(Testing.rows());
});
