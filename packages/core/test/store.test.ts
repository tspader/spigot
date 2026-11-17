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
  const at = Testing.scope();
  for (const rows of it.writes) Store.write(at, Testing.rows(rows));
  expect(Testing.dump(at)).toEqual(Testing.rows(it.expect));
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
  const at = Testing.scope(full);
  const total = () =>
    at.db.query<{ n: number }, []>("select total_changes() as n").get()!.n;
  const before = total();
  Store.write(at, Testing.rows(it.again));
  expect(total() > before).toBe(it.expect);
});

type Fts = {
  name: string;
  before: Partial<Store.Rows>;
  after?: Partial<Store.Rows>;
  other?: Partial<Store.Rows>;
  table: "threads" | "messages";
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
    table: "threads",
    query: "rust",
    expect: [1],
  },
  {
    name: "thread text",
    before: { threads: [thread({ id: 1, text: "Rust A" })] },
    table: "threads",
    query: "rust",
    expect: [1],
  },
  {
    name: "thread links",
    before: { threads: [thread({ id: 1, link: "https://rust.example" })] },
    table: "threads",
    query: "rust",
    expect: [1],
  },
  {
    name: "messages are stemmed",
    before: { messages: [text(2, "it keeps leaking")] },
    table: "messages",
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
    table: "threads",
    query: '"c++"',
    expect: [1],
  },
  {
    name: "messages stay out of threads",
    before: { messages: [text(2, "E")] },
    table: "threads",
    query: "E",
    expect: [],
  },
  {
    name: "a rewrite replaces the old text",
    before: { messages: [text(2, "G")] },
    after: { messages: [text(2, "H")] },
    table: "messages",
    query: "G OR H",
    expect: [2],
  },
  {
    name: "a rewrite drops the old terms",
    before: { messages: [text(2, "G")] },
    after: { messages: [text(2, "H")] },
    table: "messages",
    query: "G",
    expect: [],
  },
  {
    name: "a rewrite that keeps the text keeps it findable",
    before: { threads: [thread({ id: 1, title: "G", score: 1 })] },
    after: { threads: [thread({ id: 1, title: "G", score: 2 })] },
    table: "threads",
    query: "G",
    expect: [1],
  },
  {
    name: "another source's row with the same id is indexed apart",
    before: { threads: [thread({ id: 1, title: "G" })] },
    other: { threads: [thread({ id: 1, title: "H" })] },
    table: "threads",
    query: "G OR H",
    expect: [1],
  },
];

Testing.each("Store.write search", searches, (it) => {
  const at = Testing.scope(it.before);
  if (it.after !== undefined) Store.write(at, Testing.rows(it.after));
  if (it.other !== undefined) Testing.scope(it.other, "b", at.db);
  for (const table of ["threads_fts", "messages_fts"])
    at.db.exec(
      `insert into ${table}(${table}, rank) values ('integrity-check', 1)`,
    );
  const ids = at.db
    .query<{ id: number }, [string, number]>(
      `select t.id from ${it.table}_fts f join ${it.table} t on t.key = f.rowid
       where ${it.table}_fts match ? and t.source = ? order by t.id`,
    )
    .all(it.query, at.source)
    .map((r) => r.id);
  expect(ids).toEqual(it.expect);
});

type Clear = { name: string; rows: Partial<Store.Rows> };

const clears: Clear[] = [{ name: "every derived row is dropped", rows: full }];

Testing.each("Store.clear", clears, (it) => {
  const at = Testing.scope(it.rows);
  Store.clear(at);
  expect(Testing.dump(at)).toEqual(Testing.rows());
});

type Apart = {
  name: string;
  act: "write" | "clear";
  expect: { a: Partial<Store.Rows>; b: Partial<Store.Rows> };
};

const mine: Store.Rows = Testing.rows({
  threads: [thread({ id: 1, title: "A" })],
  messages: [message({ id: 1, thread: 1 })],
});

const theirs: Store.Rows = Testing.rows({
  threads: [thread({ id: 1, title: "B" })],
  messages: [message({ id: 1, thread: 1 })],
});

const acts = {
  write: () => {},
  clear: Store.clear,
};

const aparts: Apart[] = [
  {
    name: "the same ids hold different rows in two sources",
    act: "write",
    expect: { a: mine, b: theirs },
  },
  {
    name: "a clear drops only its own source",
    act: "clear",
    expect: { a: {}, b: theirs },
  },
];

Testing.each("Store sources", aparts, (it) => {
  const a = Testing.scope(mine);
  const b = Testing.scope(theirs, "b", a.db);
  acts[it.act](a);
  expect({ a: Testing.dump(a), b: Testing.dump(b) }).toEqual({
    a: Testing.rows(it.expect.a),
    b: Testing.rows(it.expect.b),
  });
});

type Found = {
  name: string;
  enrolled: string[];
  find: string;
  expect: { names?: string[]; error?: Fail.Kind };
};

const founds: Found[] = [
  {
    name: "sources are listed in the order they enrolled",
    enrolled: ["b", "a", "b"],
    find: "a",
    expect: { names: ["b", "a"] },
  },
  {
    name: "a source that never enrolled",
    enrolled: ["a"],
    find: "b",
    expect: { error: "unsynced" },
  },
];

Testing.each("Store.find", founds, async (it) => {
  const db = Store.open(":memory:");
  for (const name of it.enrolled) Store.enroll(db, name);
  const { error } = await Testing.outcome(
    () => Store.find(db, it.find),
    Fail.Error,
  );
  expect(error?.kind).toBe(it.expect.error);
  if (it.expect.names !== undefined)
    expect(Store.sources(db).map((s) => s.name)).toEqual(it.expect.names);
});
