import { Database } from "bun:sqlite";
import fs from "fs";
import path from "path";
import { Fail } from "./fail";

export namespace Store {
  export type Id = number | string;

  export type Scope = { db: Database; source: number };

  export type Named = { id: number; name: string };

  export type Container = { id: Id; name: string };

  export type Author = { id: Id; name: string; bot: number };

  export type Thread = {
    id: Id;
    container: Id | null;
    author: Id | null;
    time: number | null;
    title: string | null;
    text: string | null;
    link: string | null;
  };

  export type Message = {
    id: Id;
    thread: Id | null;
    parent: Id | null;
    author: Id | null;
    time: number | null;
    text: string | null;
  };

  // What a source says of a row it already gave, which can change where the
  // row cannot: a thread's score, whether the source hides a row or has
  // deleted it, a message's place among the replies to its parent, and how
  // many replies the source counts to it. A field left out stays as it was.
  export type Fact =
    | { thread: Id; score?: number; hidden?: number; deleted?: number }
    | {
        message: Id;
        hidden?: number;
        deleted?: number;
        rank?: number;
        replies?: number;
      };

  export type Rows = {
    containers: Container[];
    authors: Author[];
    threads: Thread[];
    messages: Message[];
    facts: Fact[];
  };

  export type Batch = Partial<Rows>;

  export type Written = { threads: number; messages: number };

  const pragmas = `
pragma journal_mode = wal;
pragma synchronous = normal;
pragma temp_store = memory;
pragma cache_size = -262144;
pragma busy_timeout = 10000;
`;

  // Ids are the source's own, an integer or a string, so their columns are untyped.
  const tables = `
create table if not exists sources (
  id   integer primary key,
  name text not null unique
);
create table if not exists containers (
  source integer not null,
  id     not null,
  name   text not null,
  primary key (source, id)
) without rowid;
create table if not exists authors (
  source integer not null,
  id     not null,
  name   text not null,
  bot    integer not null default 0,
  primary key (source, id)
) without rowid;
create index if not exists authors_bots on authors(source, id) where bot = 1;
create table if not exists threads (
  key       integer primary key,
  source    integer not null,
  id        not null,
  container,
  author,
  time      integer,
  title     text,
  text      text,
  link      text,
  unique (source, id)
);
create table if not exists messages (
  key    integer primary key,
  source integer not null,
  id     not null,
  thread,
  parent,
  author,
  time   integer,
  text   text,
  unique (source, id)
);
create index if not exists messages_thread on messages(source, thread);
create index if not exists messages_parent on messages(source, parent);
create table if not exists counts (
  source   integer primary key,
  threads  integer not null default 0,
  messages integer not null default 0
);
create table if not exists threads_facts (
  key     integer primary key,
  score   integer,
  hidden  integer,
  deleted integer
);
create table if not exists messages_facts (
  key     integer primary key,
  hidden  integer,
  deleted integer,
  rank    integer,
  replies integer
);
create table if not exists syncs (
  source   integer primary key,
  synced   integer,
  threads  integer,
  messages integer,
  failed   integer,
  error    text
);
`;

  // Columns a table gained after it was first made, added to one made before.
  const gained = [
    { table: "syncs", column: "threads", type: "integer" },
    { table: "syncs", column: "messages", type: "integer" },
  ];

  function widen(db: Database): void {
    for (const g of gained) {
      const has = db
        .query<
          unknown,
          [string]
        >(`select 1 from pragma_table_info('${g.table}') where name = ?`)
        .get(g.column);
      if (has === null)
        db.exec(`alter table ${g.table} add column ${g.column} ${g.type}`);
    }
  }

  const tokenize = `tokenize = "porter unicode61 remove_diacritics 2 tokenchars '+#'"`;

  type Fts = { table: string; columns: string[] };

  const search: Fts[] = [
    { table: "threads", columns: ["title", "text", "link"] },
    { table: "messages", columns: ["text"] },
  ];

  // Rows are written once, so the index only ever needs the insert.
  const fts = (f: Fts) => `
create virtual table if not exists ${f.table}_fts using fts5(${f.columns.join(", ")}, content = '${f.table}', content_rowid = 'key', ${tokenize});
create trigger if not exists ${f.table}_fts_insert after insert on ${f.table} begin
  insert into ${f.table}_fts(rowid, ${f.columns.join(", ")})
    values (new.key, ${f.columns.map((c) => `new.${c}`).join(", ")});
end;`;

  const schema = [tables, ...search.map(fts)].join("\n");

  // SQLite counts rows only by walking every one, so each source's totals are
  // kept beside its rows. A source without them, enrolled before they were
  // kept or just now, is counted once.
  const tally = `
insert into counts (source, threads, messages)
  select s.id,
    (select count(*) from threads t where t.source = s.id),
    (select count(*) from messages m where m.source = s.id)
  from sources s
  where not exists (select 1 from counts c where c.source = s.id)`;

  const exists = (file: string) => file === ":memory:" || fs.existsSync(file);

  export function open(file: string, create = false): Database {
    if (create && file !== ":memory:")
      fs.mkdirSync(path.dirname(file), { recursive: true });
    Fail.must(create || exists(file), "no-db", { file });
    const db = new Database(file, { readwrite: true, create, strict: true });
    db.exec(pragmas);
    db.exec(schema);
    widen(db);
    db.exec(tally);
    return db;
  }

  export function read(file: string): Database {
    Fail.must(exists(file), "no-db", { file });
    const db = new Database(file, { readonly: true, strict: true });
    db.exec("pragma busy_timeout = 10000");
    return db;
  }

  export const sources = (db: Database): Named[] =>
    db.query<Named, []>("select id, name from sources order by id").all();

  const named = (db: Database, name: string) =>
    db
      .query<{ id: number }, [string]>("select id from sources where name = ?")
      .get(name);

  export function find(db: Database, name: string): Scope {
    const row = named(db, name);
    Fail.must(row !== null, "unsynced", { source: name });
    return { db, source: row.id };
  }

  export function enroll(db: Database, name: string): Scope {
    db.query<unknown, [string]>(
      "insert or ignore into sources (name) values (?)",
    ).run(name);
    db.exec(tally);
    return find(db, name);
  }

  type Value = string | number | null;

  type Table = Exclude<keyof Rows, "facts">;

  const columns: { [K in Table]: string[] } = {
    containers: ["name"],
    authors: ["name", "bot"],
    threads: ["container", "author", "time", "title", "text", "link"],
    messages: ["thread", "parent", "author", "time", "text"],
  };

  const order = Object.keys(columns) as Table[];

  const insert = (table: Table, c: string[]) =>
    `insert or ignore into ${table} (source, id, ${c.join(", ")})
  values ($source, $id, ${c.map((name) => `$${name}`).join(", ")})`;

  const said = {
    threads: ["score", "hidden", "deleted"],
    messages: ["hidden", "deleted", "rank", "replies"],
  };

  type Said = keyof typeof said;

  const next = (name: string) => `coalesce(excluded.${name}, ${name})`;

  // Facts sit beside their row, under its key, so the row itself is never
  // written again. A fact about a row that is not held is dropped, and one
  // that says what is already held writes nothing.
  const note = (table: Said) =>
    `insert into ${table}_facts (key, ${said[table].join(", ")})
  select key, ${said[table].map((name) => `$${name}`).join(", ")}
  from ${table} where source = $source and id = $id
  on conflict (key) do update set
    ${said[table].map((name) => `${name} = ${next(name)}`).join(", ")}
  where ${said[table].map((name) => `${next(name)} is not ${name}`).join(" or ")}`;

  const told = (table: Said, fact: Fact): Record<string, Value> =>
    Object.fromEntries(
      said[table].map((name) => [
        name,
        (fact as Record<string, Value | undefined>)[name] ?? null,
      ]),
    );

  // A row already held is left as it is: the first write of an id is the
  // only one. A fact goes the other way: the last one said stands.
  export function write(at: Scope, batch: Batch): Written {
    const written = { containers: 0, authors: 0, threads: 0, messages: 0 };
    at.db.transaction(() => {
      for (const table of order) {
        const put = at.db.query<unknown, Record<string, Value>>(
          insert(table, columns[table]),
        );
        for (const row of batch[table] ?? [])
          written[table] += put.run({ ...row, source: at.source }).changes;
      }
      for (const fact of batch.facts ?? []) {
        const table = "thread" in fact ? "threads" : "messages";
        at.db.query<unknown, Record<string, Value>>(note(table)).run({
          ...told(table, fact),
          source: at.source,
          id: "thread" in fact ? fact.thread : fact.message,
        });
      }
      if (written.threads + written.messages > 0)
        at.db
          .query<
            unknown,
            [number, number, number]
          >("update counts set threads = threads + ?, messages = messages + ? where source = ?")
          .run(written.threads, written.messages, at.source);
    })();
    return { threads: written.threads, messages: written.messages };
  }

  const forget = (f: Fts) =>
    `insert into ${f.table}_fts(${f.table}_fts, rowid, ${f.columns.join(", ")})
  select 'delete', key, ${f.columns.join(", ")} from ${f.table} where source = ?`;

  export function clear(at: Scope): void {
    at.db.transaction(() => {
      for (const f of search)
        at.db.query<unknown, [number]>(forget(f)).run(at.source);
      for (const table of Object.keys(said))
        at.db
          .query<
            unknown,
            [number]
          >(`delete from ${table}_facts where key in (select key from ${table} where source = ?)`)
          .run(at.source);
      for (const table of order.toReversed())
        at.db
          .query<unknown, [number]>(`delete from ${table} where source = ?`)
          .run(at.source);
      at.db
        .query<
          unknown,
          [number]
        >("update counts set threads = 0, messages = 0 where source = ?")
        .run(at.source);
    })();
  }

  // When a source last caught up and what that run wrote, and when and why
  // a run of it last failed.
  export type Sync = {
    synced: number | null;
    threads: number | null;
    messages: number | null;
    failed: number | null;
    error: string | null;
  };

  export const synced = (at: Scope, time: number, wrote: Written): void => {
    at.db
      .query<
        unknown,
        [number, number, number, number]
      >("insert into syncs (source, synced, threads, messages) values (?, ?, ?, ?) on conflict (source) do update set synced = excluded.synced, threads = excluded.threads, messages = excluded.messages")
      .run(at.source, time, wrote.threads, wrote.messages);
  };

  export const failed = (at: Scope, time: number, error: string): void => {
    at.db
      .query<
        unknown,
        [number, number, string]
      >("insert into syncs (source, failed, error) values (?, ?, ?) on conflict (source) do update set failed = excluded.failed, error = excluded.error")
      .run(at.source, time, error);
  };

  export const never: Sync = {
    synced: null,
    threads: null,
    messages: null,
    failed: null,
    error: null,
  };

  // An index opened only to read may predate the table, or its later columns.
  export function sync(at: Scope): Sync {
    const kept = at.db
      .query("select 1 from sqlite_master where name = 'syncs'")
      .get();
    if (kept === null) return never;
    const row = at.db
      .query<Partial<Sync>, [number]>("select * from syncs where source = ?")
      .get(at.source);
    return Object.fromEntries(
      Object.keys(never).map((k) => [k, row?.[k as keyof Sync] ?? null]),
    ) as Sync;
  }

  // A run that failed since the source last caught up.
  export const failing = (s: Sync): boolean =>
    s.failed !== null && (s.synced === null || s.failed > s.synced);

  export const count = (at: Scope, table: "threads" | "messages"): number =>
    at.db
      .query<
        { n: number },
        [number]
      >(`select ${table} as n from counts where source = ?`)
      .get(at.source)!.n;
}
