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

  export type Rows = {
    containers: Container[];
    authors: Author[];
    threads: Thread[];
    messages: Message[];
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
`;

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

  const columns: { [K in keyof Rows]: string[] } = {
    containers: ["name"],
    authors: ["name", "bot"],
    threads: ["container", "author", "time", "title", "text", "link"],
    messages: ["thread", "parent", "author", "time", "text"],
  };

  const order = Object.keys(columns) as (keyof Rows)[];

  const insert = (table: keyof Rows, c: string[]) =>
    `insert or ignore into ${table} (source, id, ${c.join(", ")})
  values ($source, $id, ${c.map((name) => `$${name}`).join(", ")})`;

  // A row already held is left as it is: the first write of an id is the only one.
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

  export const count = (at: Scope, table: "threads" | "messages"): number =>
    at.db
      .query<
        { n: number },
        [number]
      >(`select ${table} as n from counts where source = ?`)
      .get(at.source)!.n;
}
