import type { Database } from "bun:sqlite";
import { z } from "zod";
import type { Store } from "./store";

export namespace Keep {
  export type Entry = { kind: string; id: Store.Id; body: unknown };

  export type Bad = { kind: string; id: Store.Id; reason: string };

  // Only payloads that could not be read are indexed, so listing them reads
  // none of the rest.
  export const tables = `
create table if not exists kept (
  kind  text not null,
  id    not null,
  body  blob not null,
  error text,
  primary key (kind, id)
) without rowid;
create index if not exists kept_bad on kept(kind, id) where error is not null;
`;

  const key = (at: { kind: string; id: Store.Id }) =>
    JSON.stringify([at.kind, at.id]);

  const reasons = (bad: Bad[]) => new Map(bad.map((b) => [key(b), b.reason]));

  // The latest payload fetched for an id replaces the one held.
  export function put(db: Database, entries: Entry[], bad: Bad[] = []): void {
    const why = reasons(bad);
    const upsert = db.query<
      unknown,
      [string, Store.Id, Uint8Array, string | null]
    >(
      "insert or replace into kept (kind, id, body, error) values (?, ?, ?, ?)",
    );
    db.transaction(() => {
      for (const entry of entries)
        upsert.run(
          entry.kind,
          entry.id,
          Bun.zstdCompressSync(JSON.stringify(entry.body)),
          why.get(key(entry)) ?? null,
        );
    })();
  }

  export function mark(db: Database, entries: Entry[], bad: Bad[]): void {
    const why = reasons(bad);
    const update = db.query<
      unknown,
      [string | null, string, Store.Id, string | null]
    >("update kept set error = ? where kind = ? and id = ? and error is not ?");
    db.transaction(() => {
      for (const entry of entries) {
        const reason = why.get(key(entry)) ?? null;
        update.run(reason, entry.kind, entry.id, reason);
      }
    })();
  }

  type Row = { kind: string; id: Store.Id; body: Uint8Array };

  const decoder = new TextDecoder();

  const entry = (row: Row): Entry => ({
    kind: row.kind,
    id: row.id,
    body: JSON.parse(decoder.decode(Bun.zstdDecompressSync(row.body))),
  });

  export function* pages(db: Database, size: number): Iterable<Entry[]> {
    const first = db.query<Row, [number]>(
      "select kind, id, body from kept order by kind, id limit ?",
    );
    const after = db.query<Row, [string, Store.Id, number]>(
      "select kind, id, body from kept where (kind, id) > (?, ?) order by kind, id limit ?",
    );
    const state = { rows: first.all(size) };
    while (state.rows.length > 0) {
      yield state.rows.map(entry);
      const last = state.rows.at(-1)!;
      state.rows = after.all(last.kind, last.id, size);
    }
  }

  // What a payload becomes: its rows, the reason it cannot be read, or null
  // when the provider leaves it out altogether.
  export type Reader = (body: unknown) => Store.Batch | string | null;

  export const reader =
    <T>(schema: z.ZodType<T>, rows: (value: T) => Store.Batch | null): Reader =>
    (body) => {
      const result = schema.safeParse(body);
      return result.success ? rows(result.data) : z.prettifyError(result.error);
    };

  export type Read = { batch: Store.Rows; keep: Entry[]; bad: Bad[] };

  export function read(
    readers: Record<string, Reader>,
    entries: Entry[],
  ): Read {
    const out: Read = {
      batch: {
        containers: [],
        authors: [],
        threads: [],
        messages: [],
        facts: [],
      },
      keep: [],
      bad: [],
    };
    for (const entry of entries) {
      const got = (readers[entry.kind] ?? (() => "unknown kind"))(entry.body);
      if (got === null) continue;
      out.keep.push(entry);
      if (typeof got === "string")
        out.bad.push({ kind: entry.kind, id: entry.id, reason: got });
      else {
        out.batch.containers.push(...(got.containers ?? []));
        out.batch.authors.push(...(got.authors ?? []));
        out.batch.threads.push(...(got.threads ?? []));
        out.batch.messages.push(...(got.messages ?? []));
        out.batch.facts.push(...(got.facts ?? []));
      }
    }
    return out;
  }

  type Readers = Record<string, Reader>;

  // The part of a provider's ctx that keeping needs.
  type Ctx = { db: Database; emit: (batch: Store.Batch) => void };

  // Emits what the entries read as, then keeps them. `also` runs in the
  // same transaction, which is where a provider moves its cursor.
  export function save(
    ctx: Ctx,
    readers: Readers,
    entries: Entry[],
    also: () => void = () => {},
  ): void {
    const got = read(readers, entries);
    ctx.emit(got.batch);
    ctx.db.transaction(() => {
      put(ctx.db, got.keep, got.bad);
      also();
    })();
  }

  // Emits everything kept once more, as it reads now, and notes what no
  // longer reads.
  export function replay(ctx: Ctx, readers: Readers, size: number): void {
    for (const entries of pages(ctx.db, size)) {
      const got = read(readers, entries);
      ctx.emit(got.batch);
      mark(ctx.db, entries, got.bad);
    }
  }

  export const bad = (db: Database): Bad[] =>
    db
      .query<
        Bad,
        []
      >("select kind, id, error as reason from kept where error is not null order by kind, id")
      .all();
}
