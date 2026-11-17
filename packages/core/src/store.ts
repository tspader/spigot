import { Database } from "bun:sqlite";
import fs from "fs";
import path from "path";
import { Fail } from "./fail";
import { todo } from "./todo";

export namespace Store {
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
create table if not exists containers (
  id   integer primary key,
  name text not null
);
create table if not exists authors (
  id   integer primary key,
  name text not null,
  bot  integer not null default 0
);
create table if not exists threads (
  id        integer primary key,
  container integer,
  author    integer,
  time      integer,
  title     text,
  text      text,
  link      text,
  score     integer,
  kids      text,
  extra     text,
  gone      integer not null default 0
);
create table if not exists messages (
  id     integer primary key,
  thread integer,
  parent integer,
  author integer,
  time   integer,
  text   text,
  kids   text,
  gone   integer not null default 0
);
create table if not exists raw (
  kind  text not null,
  id    integer not null,
  body  blob not null,
  error text,
  primary key (kind, id)
) without rowid;
create table if not exists task (
  op     text primary key,
  cursor text,
  wait   integer,
  done   integer
);
create table if not exists seen (
  kind text not null,
  id   integer not null,
  primary key (kind, id)
) without rowid;
create index if not exists messages_thread on messages(thread);
create index if not exists messages_parent on messages(parent);
`;

  const tokenize = `tokenize = "porter unicode61 remove_diacritics 2 tokenchars '+#'"`;

  type Fts = { table: string; columns: string[] };

  const search: Fts[] = [
    { table: "threads", columns: ["title", "text", "link"] },
    { table: "messages", columns: ["text"] },
  ];

  const mirror = (f: Fts, row: "new" | "old", del: boolean) => `
  insert into ${f.table}_fts(${del ? `${f.table}_fts, ` : ""}rowid, ${f.columns.join(", ")})
    values (${del ? "'delete', " : ""}${row}.id, ${f.columns.map((c) => `${row}.${c}`).join(", ")});`;

  const fts = (f: Fts) => `
create virtual table if not exists ${f.table}_fts using fts5(${f.columns.join(", ")}, content = '${f.table}', content_rowid = 'id', ${tokenize});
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

  export const write = (db: Database, rows: Rows): void => todo();

  export const mark = (db: Database, rows: Rows): void => todo();

  export const sweep = (db: Database): number => todo();

  export const clear = (db: Database): void => todo();
}
