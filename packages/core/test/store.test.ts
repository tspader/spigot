import { afterAll, expect } from "bun:test";
import { Database } from "bun:sqlite";
import fs from "fs";
import path from "path";
import { Fail } from "../src/fail";
import { Store } from "../src/store";
import { Testing } from "./testing";

const { thread, message } = Testing;

const dir = path.join(Testing.tmp, "store");

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

type Failure = Fail.Kind | "SQLiteError";

const failure = (error: Error | undefined): Failure | undefined =>
  error instanceof Fail.Error ? error.kind : (error?.name as Failure);

type Open = {
  name: string;
  file: "none" | "made" | "memory";
  open: (file: string) => Database;
  then?: (db: Database) => unknown;
  expect: { error?: Failure; exists: boolean };
};

const opens: Open[] = [
  {
    name: "open refuses a missing file",
    file: "none",
    open: (file) => Store.open(file),
    expect: { error: "no-db", exists: false },
  },
  {
    name: "read refuses a missing file",
    file: "none",
    open: Store.read,
    expect: { error: "no-db", exists: false },
  },
  {
    name: "open makes a missing file and its folder when asked",
    file: "none",
    open: (file) => Store.open(file, true),
    expect: { exists: true },
  },
  {
    name: "open takes memory",
    file: "memory",
    open: (file) => Store.open(file),
    expect: { exists: true },
  },
  {
    name: "open takes a file already made",
    file: "made",
    open: (file) => Store.open(file),
    then: (db) => Store.find(db, "a"),
    expect: { exists: true },
  },
  {
    name: "read finds an enrolled source",
    file: "made",
    open: Store.read,
    then: (db) => Store.find(db, "a"),
    expect: { exists: true },
  },
  {
    name: "find refuses a source that never enrolled",
    file: "made",
    open: Store.read,
    then: (db) => Store.find(db, "b"),
    expect: { error: "unsynced", exists: true },
  },
  {
    name: "enroll refuses a read-only index",
    file: "made",
    open: Store.read,
    then: (db) => Store.enroll(db, "b"),
    expect: { error: "SQLiteError", exists: true },
  },
  {
    name: "write refuses a read-only index",
    file: "made",
    open: Store.read,
    then: (db) =>
      Store.write(Store.find(db, "a"), { threads: [thread({ id: 1 })] }),
    expect: { error: "SQLiteError", exists: true },
  },
];

function use(db: Database, then: (db: Database) => unknown = () => {}) {
  try {
    then(db);
  } finally {
    db.close();
  }
}

Testing.each("Store.open", opens, async (it) => {
  const here = path.join(dir, it.name.replaceAll(" ", "-"));
  const file =
    it.file === "memory" ? ":memory:" : path.join(here, "a", "index.sqlite");
  fs.rmSync(here, { recursive: true, force: true });
  if (it.file === "made")
    use(Store.open(file, true), (db) => Store.enroll(db, "a"));
  const { error } = await Testing.outcome(
    () => use(it.open(file), it.then),
    Error,
  );
  expect(failure(error)).toBe(it.expect.error);
  expect(file === ":memory:" || fs.existsSync(file)).toBe(it.expect.exists);
});

type Write = {
  name: string;
  writes: Store.Batch[];
  expect: { rows: Partial<Store.Rows>; written: Store.Written[] };
};

const full: Store.Rows = {
  containers: [{ id: 1, name: "A" }],
  authors: [{ id: 1, name: "A", bot: 1 }],
  threads: [thread({ id: 1, container: 1, author: 1, title: "T" })],
  messages: [message({ id: 1, thread: 1, author: 1, text: "C" })],
  facts: [
    { thread: 1, score: 3, hidden: 0, deleted: 0 },
    { message: 1, hidden: 0, deleted: 1, rank: 2, replies: 5 },
  ],
};

const changed: Store.Rows = {
  containers: [{ id: 1, name: "B" }],
  authors: [{ id: 1, name: "B", bot: 0 }],
  threads: [
    thread({
      id: 1,
      container: 2,
      author: 2,
      time: 5,
      title: "U",
      text: "V",
      link: "L",
    }),
  ],
  messages: [
    message({ id: 1, thread: 2, parent: 3, author: 2, time: 5, text: "D" }),
  ],
  facts: [],
};

const none = { threads: 0, messages: 0 };

const writes: Write[] = [
  {
    name: "every table takes rows",
    writes: [full],
    expect: { rows: full, written: [{ threads: 1, messages: 1 }] },
  },
  {
    name: "a repeated container is ignored and the first write wins",
    writes: [
      { containers: full.containers },
      { containers: changed.containers },
    ],
    expect: { rows: { containers: full.containers }, written: [none, none] },
  },
  {
    name: "a repeated author is ignored and the first write wins",
    writes: [{ authors: full.authors }, { authors: changed.authors }],
    expect: { rows: { authors: full.authors }, written: [none, none] },
  },
  {
    name: "a repeated thread is ignored and the first write wins",
    writes: [{ threads: full.threads }, { threads: changed.threads }],
    expect: {
      rows: { threads: full.threads },
      written: [{ threads: 1, messages: 0 }, none],
    },
  },
  {
    name: "a repeated message is ignored and the first write wins",
    writes: [{ messages: full.messages }, { messages: changed.messages }],
    expect: {
      rows: { messages: full.messages },
      written: [{ threads: 0, messages: 1 }, none],
    },
  },
  {
    name: "a repeat of every table at once is ignored",
    writes: [full, changed, full],
    expect: { rows: full, written: [{ threads: 1, messages: 1 }, none, none] },
  },
  {
    name: "the first of a repeat inside one write wins",
    writes: [
      {
        authors: [
          { id: 1, name: "A", bot: 0 },
          { id: 1, name: "B", bot: 1 },
        ],
        threads: [thread({ id: 1, title: "A" }), thread({ id: 1, title: "B" })],
      },
    ],
    expect: {
      rows: {
        authors: [{ id: 1, name: "A", bot: 0 }],
        threads: [thread({ id: 1, title: "A" })],
      },
      written: [{ threads: 1, messages: 0 }],
    },
  },
  {
    name: "a write counts only the rows it adds",
    writes: [
      { threads: [thread({ id: 1 })], messages: [message({ id: 1 })] },
      {
        threads: [thread({ id: 1 }), thread({ id: 2 })],
        messages: [message({ id: 1 }), message({ id: 2 }), message({ id: 3 })],
      },
    ],
    expect: {
      rows: {
        threads: [thread({ id: 1 }), thread({ id: 2 })],
        messages: [message({ id: 1 }), message({ id: 2 }), message({ id: 3 })],
      },
      written: [
        { threads: 1, messages: 1 },
        { threads: 1, messages: 2 },
      ],
    },
  },
  {
    name: "integer and string ids stay apart",
    writes: [
      {
        containers: [
          { id: 42, name: "A" },
          { id: "42", name: "B" },
        ],
        authors: [
          { id: 42, name: "A", bot: 0 },
          { id: "42", name: "B", bot: 0 },
        ],
        threads: [
          thread({ id: "42", title: "B" }),
          thread({ id: 42, title: "A" }),
        ],
        messages: [
          message({ id: 42, thread: 42 }),
          message({ id: "42", thread: "42" }),
        ],
      },
      { threads: [thread({ id: "42", title: "C" })] },
    ],
    expect: {
      rows: {
        containers: [
          { id: 42, name: "A" },
          { id: "42", name: "B" },
        ],
        authors: [
          { id: 42, name: "A", bot: 0 },
          { id: "42", name: "B", bot: 0 },
        ],
        threads: [
          thread({ id: 42, title: "A" }),
          thread({ id: "42", title: "B" }),
        ],
        messages: [
          message({ id: 42, thread: 42 }),
          message({ id: "42", thread: "42" }),
        ],
      },
      written: [{ threads: 2, messages: 2 }, none],
    },
  },
  {
    name: "references need no target",
    writes: [
      {
        threads: [thread({ id: 1, container: 9, author: "u" })],
        messages: [message({ id: 1, thread: 8, parent: "p", author: 9 })],
      },
    ],
    expect: {
      rows: {
        threads: [thread({ id: 1, container: 9, author: "u" })],
        messages: [message({ id: 1, thread: 8, parent: "p", author: 9 })],
      },
      written: [{ threads: 1, messages: 1 }],
    },
  },
  {
    name: "a fact said again stands, and what it leaves out stays",
    writes: [
      {
        threads: [thread({ id: 1 })],
        messages: [message({ id: 1 })],
        facts: [
          { thread: 1, score: 1, hidden: 0, deleted: 0 },
          { message: 1, hidden: 1, rank: 4 },
        ],
      },
      {
        facts: [
          { thread: 1, score: 9 },
          { message: 1, rank: 0 },
        ],
      },
      {
        facts: [
          { thread: 1, hidden: 1 },
          { message: 1, hidden: 0 },
        ],
      },
    ],
    expect: {
      rows: {
        threads: [thread({ id: 1 })],
        messages: [message({ id: 1 })],
        facts: [
          { thread: 1, score: 9, hidden: 1, deleted: 0 },
          { message: 1, hidden: 0, rank: 0 },
        ],
      },
      written: [{ threads: 1, messages: 1 }, none, none],
    },
  },
  {
    name: "a fact about a row that is not held is dropped",
    writes: [
      {
        facts: [
          { thread: 1, score: 1 },
          { message: 1, rank: 0 },
        ],
      },
      { threads: [thread({ id: 1 })], messages: [message({ id: 1 })] },
    ],
    expect: {
      rows: { threads: [thread({ id: 1 })], messages: [message({ id: 1 })] },
      written: [none, { threads: 1, messages: 1 }],
    },
  },
  {
    name: "a thread and a message with one id keep their own facts",
    writes: [
      {
        threads: [thread({ id: 1 }), thread({ id: "1" })],
        messages: [message({ id: 1 })],
        facts: [
          { thread: 1, score: 2 },
          { thread: "1", score: 3 },
          { message: 1, deleted: 1 },
        ],
      },
    ],
    expect: {
      rows: {
        threads: [thread({ id: 1 }), thread({ id: "1" })],
        messages: [message({ id: 1 })],
        facts: [
          { thread: 1, score: 2 },
          { thread: "1", score: 3 },
          { message: 1, deleted: 1 },
        ],
      },
      written: [{ threads: 2, messages: 1 }],
    },
  },
];

Testing.each("Store.write", writes, (it) => {
  const at = Testing.scope();
  const written = it.writes.map((batch) => Store.write(at, batch));
  expect({ rows: Testing.dump(at), written }).toEqual({
    rows: Testing.rows(it.expect.rows),
    written: it.expect.written,
  });
});

type Change = { name: string; again: Store.Batch; expect: boolean };

const changes: Change[] = [
  { name: "an identical repeat changes nothing", again: full, expect: false },
  { name: "a different repeat changes nothing", again: changed, expect: false },
  {
    name: "a new row changes the index",
    again: { threads: [thread({ id: 2 })] },
    expect: true,
  },
  {
    name: "a fact that says what is held changes nothing",
    again: {
      facts: [
        { thread: 1, score: 3 },
        { message: 1, rank: 2 },
      ],
    },
    expect: false,
  },
  {
    name: "a fact that says something new changes the index",
    again: { facts: [{ thread: 1, score: 4 }] },
    expect: true,
  },
];

Testing.each("Store.write changes", changes, (it) => {
  const at = Testing.scope(full);
  const total = () =>
    at.db.query<{ n: number }, []>("select total_changes() as n").get()!.n;
  const before = total();
  Store.write(at, it.again);
  expect(total() > before).toBe(it.expect);
});

type Step = ["a" | "b", Store.Batch | "clear"];

type Fts = {
  name: string;
  steps: Step[];
  table: "threads" | "messages";
  query: string;
  expect: [string, Store.Id][];
};

const text = (id: Store.Id, text: string) => message({ id, text });

const titled = (id: Store.Id, title: string) => thread({ id, title });

const searches: Fts[] = [
  {
    name: "thread titles",
    steps: [["a", { threads: [titled(1, "Rust A"), titled(2, "B")] }]],
    table: "threads",
    query: "rust",
    expect: [["a", 1]],
  },
  {
    name: "thread text",
    steps: [["a", { threads: [thread({ id: 1, text: "Rust A" })] }]],
    table: "threads",
    query: "rust",
    expect: [["a", 1]],
  },
  {
    name: "thread links",
    steps: [
      ["a", { threads: [thread({ id: 1, link: "https://rust.example" })] }],
    ],
    table: "threads",
    query: "rust",
    expect: [["a", 1]],
  },
  {
    name: "messages are stemmed",
    steps: [["a", { messages: [text(2, "it keeps leaking")] }]],
    table: "messages",
    query: "leak",
    expect: [["a", 2]],
  },
  {
    name: "c++ is its own token",
    steps: [["a", { threads: [titled(1, "C++ A"), titled(2, "C A")] }]],
    table: "threads",
    query: '"c++"',
    expect: [["a", 1]],
  },
  {
    name: "messages stay out of threads",
    steps: [["a", { messages: [text(2, "E")] }]],
    table: "threads",
    query: "E",
    expect: [],
  },
  {
    name: "a repeated row is indexed once",
    steps: [
      ["a", { threads: [titled(1, "G")] }],
      ["a", { threads: [titled(1, "G")] }],
      ["a", { threads: [titled(1, "G"), titled(1, "G")] }],
    ],
    table: "threads",
    query: "G",
    expect: [["a", 1]],
  },
  {
    name: "a repeat leaves the first text findable",
    steps: [
      ["a", { messages: [text(2, "G")] }],
      ["a", { messages: [text(2, "H")] }],
    ],
    table: "messages",
    query: "G",
    expect: [["a", 2]],
  },
  {
    name: "a repeat adds none of its own text",
    steps: [
      ["a", { messages: [text(2, "G")] }],
      ["a", { messages: [text(2, "H")] }],
    ],
    table: "messages",
    query: "H",
    expect: [],
  },
  {
    name: "integer and string ids are indexed apart",
    steps: [["a", { threads: [titled(42, "G"), titled("42", "G")] }]],
    table: "threads",
    query: "G",
    expect: [
      ["a", 42],
      ["a", "42"],
    ],
  },
  {
    name: "the same id in two sources is two rows",
    steps: [
      ["a", { threads: [titled(1, "G")] }],
      ["b", { threads: [titled(1, "H")] }],
    ],
    table: "threads",
    query: "G OR H",
    expect: [
      ["a", 1],
      ["b", 1],
    ],
  },
  {
    name: "a clear drops the source's threads and leaves the other's",
    steps: [
      ["a", { threads: [titled(1, "G")] }],
      ["b", { threads: [titled(1, "G")] }],
      ["a", "clear"],
    ],
    table: "threads",
    query: "G",
    expect: [["b", 1]],
  },
  {
    name: "a clear drops the source's messages and leaves the other's",
    steps: [
      ["b", { messages: [text(2, "G")] }],
      ["a", { messages: [text(2, "G"), text(3, "G")] }],
      ["a", "clear"],
    ],
    table: "messages",
    query: "G",
    expect: [["b", 2]],
  },
  {
    name: "a cleared source takes its rows again",
    steps: [
      ["a", { threads: [titled(1, "G")] }],
      ["a", "clear"],
      ["a", { threads: [titled(1, "H")] }],
    ],
    table: "threads",
    query: "G OR H",
    expect: [["a", 1]],
  },
];

Testing.each("Store search", searches, (it) => {
  const db = Store.open(":memory:");
  const scopes = { a: Store.enroll(db, "a"), b: Store.enroll(db, "b") };
  for (const [name, step] of it.steps)
    if (step === "clear") Store.clear(scopes[name]);
    else Store.write(scopes[name], step);
  for (const table of ["threads_fts", "messages_fts"])
    db.exec(
      `insert into ${table}(${table}, rank) values ('integrity-check', 1)`,
    );
  const found = db
    .query<{ source: string | null; id: Store.Id | null }, [string]>(
      `select s.name as source, t.id from ${it.table}_fts f
       left join ${it.table} t on t.key = f.rowid
       left join sources s on s.id = t.source
       where ${it.table}_fts match ? order by f.rowid`,
    )
    .all(it.query)
    .map((row) => [row.source, row.id]);
  expect(found).toEqual(it.expect);
});

type Apart = {
  name: string;
  act: "write" | "clear";
  expect: { a: Partial<Store.Rows>; b: Partial<Store.Rows> };
};

const mine: Store.Rows = Testing.rows({
  containers: [{ id: 1, name: "A" }],
  authors: [{ id: 1, name: "A", bot: 0 }],
  threads: [thread({ id: 1, title: "A" })],
  messages: [message({ id: 1, thread: 1 })],
  facts: [
    { thread: 1, score: 1 },
    { message: 1, rank: 1 },
  ],
});

const theirs: Store.Rows = Testing.rows({
  containers: [{ id: 1, name: "B" }],
  authors: [{ id: 1, name: "B", bot: 1 }],
  threads: [thread({ id: 1, title: "B" })],
  messages: [message({ id: 1, thread: 1, text: "B" })],
  facts: [
    { thread: 1, score: 2 },
    { message: 1, hidden: 1 },
  ],
});

const acts = { write: () => {}, clear: Store.clear };

const aparts: Apart[] = [
  {
    name: "the same ids hold different rows in two sources",
    act: "write",
    expect: { a: mine, b: theirs },
  },
  {
    name: "a clear drops every row of its own source only",
    act: "clear",
    expect: { a: {}, b: theirs },
  },
];

Testing.each("Store sources", aparts, (it) => {
  const a = Testing.scope(mine);
  const b = Testing.scope(theirs, "b", a.db);
  acts[it.act](a);
  const held = { a: Testing.dump(a), b: Testing.dump(b) };
  expect(held).toEqual({
    a: Testing.rows(it.expect.a),
    b: Testing.rows(it.expect.b),
  });
  // A fact left behind would be read as the next row's to take its key.
  const facts = a.db
    .query<
      { n: number },
      []
    >("select (select count(*) from threads_facts) + (select count(*) from messages_facts) as n")
    .get()!.n;
  expect(facts).toBe(held.a.facts.length + held.b.facts.length);
});

type Count = {
  name: string;
  writes: (Store.Batch | "clear")[];
  other?: Store.Batch;
  // Opened again from a file made before counts were kept.
  before?: true;
  expect: Store.Written;
};

const counts: Count[] = [
  { name: "nothing written", writes: [], expect: none },
  {
    name: "rows are counted",
    writes: [
      {
        threads: [thread({ id: 1 }), thread({ id: "1" })],
        messages: [message({ id: 1 }), message({ id: 2 }), message({ id: 3 })],
      },
    ],
    expect: { threads: 2, messages: 3 },
  },
  {
    name: "a repeat is counted once",
    writes: [full, full, changed],
    expect: { threads: 1, messages: 1 },
  },
  {
    name: "another source's rows are not counted",
    writes: [{ threads: [thread({ id: 1 })] }],
    other: full,
    expect: { threads: 1, messages: 0 },
  },
  {
    name: "a clear zeroes the count",
    writes: [full, "clear"],
    other: full,
    expect: none,
  },
  {
    name: "a cleared source counts what it takes again",
    writes: [full, "clear", changed],
    expect: { threads: 1, messages: 1 },
  },
  {
    name: "a file made before counts were kept is counted when opened",
    writes: [
      {
        threads: [thread({ id: 1 }), thread({ id: 2 })],
        messages: [message({ id: 1 })],
      },
    ],
    other: full,
    before: true,
    expect: { threads: 2, messages: 1 },
  },
];

function reopen(at: Store.Scope, name: string): Store.Scope {
  const file = path.join(dir, "count", `${name.replaceAll(" ", "-")}.sqlite`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.rmSync(file, { force: true });
  at.db.exec("drop table counts");
  at.db.query<unknown, [string]>("vacuum into ?").run(file);
  return Store.find(Store.open(file), "a");
}

Testing.each("Store.count", counts, (it) => {
  const first = Testing.scope();
  Testing.scope(it.other, "b", first.db);
  for (const step of it.writes)
    if (step === "clear") Store.clear(first);
    else Store.write(first, step);
  const at = it.before ? reopen(first, it.name) : first;
  expect({
    threads: Store.count(at, "threads"),
    messages: Store.count(at, "messages"),
  }).toEqual(it.expect);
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
  {
    name: "nothing enrolled",
    enrolled: [],
    find: "a",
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

type Enroll = { name: string; names: string[]; expect: number[] };

const enrolls: Enroll[] = [
  { name: "each name gets its own source", names: ["a", "b"], expect: [1, 2] },
  {
    name: "enrolling again finds the same source",
    names: ["a", "b", "a"],
    expect: [1, 2, 1],
  },
];

Testing.each("Store.enroll", enrolls, (it) => {
  const db = Store.open(":memory:");
  expect(it.names.map((name) => Store.enroll(db, name).source)).toEqual(
    it.expect,
  );
});

type Widen = {
  name: string;
  then: (at: Store.Scope) => void;
  expect: { read: Store.Sync; open: Store.Sync };
};

const old = `
create table sources (id integer primary key, name text not null unique);
create table syncs (source integer primary key, synced integer, failed integer, error text);
insert into sources (id, name) values (1, 'a');
insert into syncs (source, synced) values (1, 5);`;

const widens: Widen[] = [
  {
    name: "a syncs table made before its counts reads them as unknown",
    then: () => {},
    expect: {
      read: { ...Store.never, synced: 5 },
      open: { ...Store.never, synced: 5 },
    },
  },
  {
    name: "a syncs table made before its counts gains them when opened",
    then: (at) => Store.synced(at, 6, { threads: 1, messages: 2 }),
    expect: {
      read: { ...Store.never, synced: 5 },
      open: { ...Store.never, synced: 6, threads: 1, messages: 2 },
    },
  },
];

Testing.each("Store.sync widens", widens, (it) => {
  const here = path.join(dir, it.name.replaceAll(" ", "-"));
  fs.rmSync(here, { recursive: true, force: true });
  fs.mkdirSync(here, { recursive: true });
  const file = path.join(here, "index.sqlite");
  const made = new Database(file, { create: true });
  made.exec(old);
  made.close();
  const read = Store.read(file);
  const before = Store.sync(Store.find(read, "a"));
  read.close();
  const db = Store.open(file);
  const at = Store.find(db, "a");
  it.then(at);
  const after = Store.sync(at);
  db.close();
  expect({ read: before, open: after }).toEqual(it.expect);
});
