import type { Database } from "bun:sqlite";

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
}
