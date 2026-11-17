import type { Store } from "./store";

export namespace Mark {
  export type Mark = { id: number; value: number };

  export const get = (at: Store.Scope): Map<number, number> =>
    new Map(
      at.db
        .query<Mark, [number]>("select id, value from marks where source = ?")
        .all(at.source)
        .map((mark) => [mark.id, mark.value]),
    );

  export function set(at: Store.Scope, marks: Mark[]): void {
    const put = at.db.query<unknown, [number, number, number]>(
      `insert into marks (source, id, value) values (?, ?, ?)
       on conflict (source, id) do update set value = max(value, excluded.value)`,
    );
    at.db.transaction(() => {
      for (const mark of marks) put.run(at.source, mark.id, mark.value);
    })();
  }
}
