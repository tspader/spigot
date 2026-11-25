import type { Database } from "bun:sqlite";
import type { z } from "zod";

export namespace State {
  export const tables = `
create table if not exists state (
  key   text primary key,
  value text not null
) without rowid;
`;

  export const get = (db: Database, key: string): string | null =>
    db
      .query<
        { value: string },
        [string]
      >("select value from state where key = ?")
      .get(key)?.value ?? null;

  export function set(db: Database, key: string, value: string): void {
    db.query<unknown, [string, string]>(
      "insert or replace into state (key, value) values (?, ?)",
    ).run(key, value);
  }

  // A value kept as json, read back in the shape it was written in; null
  // when nothing has been kept under the key.
  export function read<T>(
    db: Database,
    key: string,
    schema: z.ZodType<T>,
  ): T | null {
    const text = get(db, key);
    return text === null ? null : schema.parse(JSON.parse(text));
  }

  export const write = (db: Database, key: string, value: unknown): void =>
    set(db, key, JSON.stringify(value));
}
