import type { Store } from "./store";

export namespace Raw {
  export type Entry = { kind: string; id: number; body: unknown };

  export type Bad = { kind: string; id: number; reason: string };

  const key = (at: { kind: string; id: number }) => `${at.kind} ${at.id}`;

  export function put(at: Store.Scope, entries: Entry[], bad: Bad[]): void {
    const reasons = new Map(bad.map((b) => [key(b), b.reason]));
    const upsert = at.db.query<
      unknown,
      [number, string, number, Uint8Array, string | null]
    >(
      `insert into raw (source, kind, id, body, error) values (?, ?, ?, ?, ?)
       on conflict (source, kind, id) do update set body = excluded.body, error = excluded.error`,
    );
    at.db.transaction(() => {
      for (const entry of entries)
        upsert.run(
          at.source,
          entry.kind,
          entry.id,
          Bun.zstdCompressSync(JSON.stringify(entry.body)),
          reasons.get(key(entry)) ?? null,
        );
    })();
  }

  type Row = { kind: string; id: number; body: Uint8Array };

  const decoder = new TextDecoder();

  const entry = (row: Row): Entry => ({
    kind: row.kind,
    id: row.id,
    body: JSON.parse(decoder.decode(Bun.zstdDecompressSync(row.body))),
  });

  export function* pages(at: Store.Scope, size: number): Iterable<Entry[]> {
    const first = at.db.query<Row, [number, number]>(
      "select kind, id, body from raw where source = ? order by kind, id limit ?",
    );
    const after = at.db.query<Row, [number, string, number, number]>(
      "select kind, id, body from raw where source = ? and (kind, id) > (?, ?) order by kind, id limit ?",
    );
    const state = { rows: first.all(at.source, size) };
    while (state.rows.length > 0) {
      yield state.rows.map(entry);
      const last = state.rows.at(-1)!;
      state.rows = after.all(at.source, last.kind, last.id, size);
    }
  }

  export const bad = (at: Store.Scope): Bad[] =>
    at.db
      .query<
        Bad,
        [number]
      >("select kind, id, error as reason from raw where source = ? and error is not null order by kind, id")
      .all(at.source);
}
