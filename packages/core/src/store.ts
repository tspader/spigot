import { Database } from "bun:sqlite";
import fs from "fs";
import path from "path";
import { Fail } from "./fail";

export namespace Store {
  export type Scope = { db: Database; source: number };

  export type Named = { id: number; name: string };

  export type Container = { id: number; name: string };

  export type Author = { id: number; name: string; bot: number };

  export type Thread = {
    id: number;
    container: number | null;
    author: number | null;
    time: number | null;
    title: string | null;
    text: string | null;
    link: string | null;
    score: number | null;
    kids: string | null;
    extra: string | null;
    gone: number;
  };

  export type Message = {
    id: number;
    thread: number | null;
    parent: number | null;
    author: number | null;
    time: number | null;
    text: string | null;
    kids: string | null;
    gone: number;
  };

  export type Rows = {
    containers: Container[];
    authors: Author[];
    threads: Thread[];
    messages: Message[];
  };

  const pragmas = `
pragma synchronous = normal;
pragma temp_store = memory;
pragma cache_size = -262144;
pragma busy_timeout = 10000;
`;

  const tables = `
create table if not exists sources (
  id   integer primary key,
  name text not null unique
);
create table if not exists containers (
  source integer not null,
  id     integer not null,
  name   text not null,
  primary key (source, id)
) without rowid;
create table if not exists authors (
  source integer not null,
  id     integer not null,
  name   text not null,
  bot    integer not null default 0,
  primary key (source, id)
) without rowid;
create table if not exists threads (
  key       integer primary key,
  source    integer not null,
  id        integer not null,
  container integer,
  author    integer,
  time      integer,
  title     text,
  text      text,
  link      text,
  score     integer,
  kids      text,
  extra     text,
  gone      integer not null default 0,
  unique (source, id)
);
create table if not exists messages (
  key    integer primary key,
  source integer not null,
  id     integer not null,
  thread integer,
  parent integer,
  author integer,
  time   integer,
  text   text,
  kids   text,
  gone   integer not null default 0,
  unique (source, id)
);
create table if not exists raw (
  source integer not null,
  kind   text not null,
  id     integer not null,
  body   blob not null,
  error  text,
  primary key (source, kind, id)
) without rowid;
create table if not exists task (
  source integer primary key,
  cursor text,
  done   integer
);
create table if not exists limits (
  bucket text primary key,
  until  integer not null
) without rowid;
create table if not exists marks (
  source integer not null,
  id     integer not null,
  value  integer not null,
  primary key (source, id)
) without rowid;
create index if not exists messages_thread on messages(source, thread);
create index if not exists messages_parent on messages(source, parent);
`;

  const tokenize = `tokenize = "porter unicode61 remove_diacritics 2 tokenchars '+#'"`;

  type Fts = { table: string; columns: string[] };

  const search: Fts[] = [
    { table: "threads", columns: ["title", "text", "link"] },
    { table: "messages", columns: ["text"] },
  ];

  const mirror = (f: Fts, row: "new" | "old", del: boolean) => `
  insert into ${f.table}_fts(${del ? `${f.table}_fts, ` : ""}rowid, ${f.columns.join(", ")})
    values (${del ? "'delete', " : ""}${row}.key, ${f.columns.map((c) => `${row}.${c}`).join(", ")});`;

  const fts = (f: Fts) => `
create virtual table if not exists ${f.table}_fts using fts5(${f.columns.join(", ")}, content = '${f.table}', content_rowid = 'key', ${tokenize});
create trigger if not exists ${f.table}_fts_insert after insert on ${f.table} begin ${mirror(f, "new", false)}
end;
create trigger if not exists ${f.table}_fts_update after update of ${f.columns.join(", ")} on ${f.table} begin ${mirror(f, "old", true)} ${mirror(f, "new", false)}
end;
create trigger if not exists ${f.table}_fts_delete after delete on ${f.table} begin ${mirror(f, "old", true)}
end;`;

  const schema = [tables, ...search.map(fts)].join("\n");

  const exists = (file: string) => file === ":memory:" || fs.existsSync(file);

  export function open(file: string, create = false): Database {
    if (create && file !== ":memory:")
      fs.mkdirSync(path.dirname(file), { recursive: true });
    Fail.must(create || exists(file), "no-db", { file });
    const db = new Database(file, { readwrite: true, create, strict: true });
    db.exec(pragmas);
    db.exec(schema);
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
    return find(db, name);
  }

  type Value = string | number | null;

  const columns: { [K in keyof Rows]: string[] } = {
    containers: ["name"],
    authors: ["name", "bot"],
    threads: [
      "container",
      "author",
      "time",
      "title",
      "text",
      "link",
      "score",
      "kids",
      "extra",
      "gone",
    ],
    messages: ["thread", "parent", "author", "time", "text", "kids", "gone"],
  };

  const order = Object.keys(columns) as (keyof Rows)[];

  const upsert = (table: keyof Rows, c: string[]) =>
    `insert into ${table} (source, id, ${c.join(", ")})
  values ($source, $id, ${c.map((name) => `$${name}`).join(", ")})
  on conflict (source, id) do update set ${c.map((name) => `${name} = excluded.${name}`).join(", ")}
  where (${c.map((name) => `${table}.${name}`).join(", ")}) is not (${c.map((name) => `excluded.${name}`).join(", ")})`;

  export function write(at: Scope, rows: Rows): void {
    at.db.transaction(() => {
      for (const table of order) {
        const put = at.db.query<unknown, Record<string, Value>>(
          upsert(table, columns[table]),
        );
        for (const row of rows[table]) put.run({ ...row, source: at.source });
      }
    })();
  }

  export function clear(at: Scope): void {
    at.db.transaction(() => {
      for (const table of order.toReversed())
        at.db
          .query<unknown, [number]>(`delete from ${table} where source = ?`)
          .run(at.source);
    })();
  }
}
