export namespace Fail {
  export type Data = {
    "no-db": { file: string };
    unsynced: { source: string };
    "not-found": { what: "thread" | "message"; id: number };
    "not-in-thread": { id: number };
    "bad-query": { query: string; reason: string };
    "bad-since": { since: string };
    http: { url: string; reason: string };
    "bad-response": { url: string; reason: string };
    throttled: { url: string; until: number };
  };
  export type Kind = keyof Data;

  const messages: { [K in Kind]: (data: Data[K]) => string } = {
    "no-db": (d) => `no database at ${d.file}`,
    unsynced: (d) => `nothing has been synced for ${d.source}`,
    "not-found": (d) => `no ${d.what} ${d.id}`,
    "not-in-thread": (d) =>
      `${d.id} is not a visible reply here with these options`,
    "bad-query": (d) =>
      `bad FTS5 query ${JSON.stringify(d.query)}: ${d.reason}; quote words with punctuation ("local-first", "c++", "node.js"), and operators are AND OR NOT NEAR(a b, 5)`,
    "bad-since": (d) =>
      `since takes a date (2024, 2024-06, 2024-06-01) or a span back from now (30d, 6m, 2y), not ${d.since}`,
    http: (d) => `GET ${d.url} failed: ${d.reason}`,
    "bad-response": (d) =>
      `GET ${d.url} returned something unexpected: ${d.reason}`,
    throttled: (d) =>
      `GET ${d.url} is rate limited until ${new Date(d.until).toISOString()}`,
  };

  export class Error<K extends Kind = Kind> extends globalThis.Error {
    constructor(
      readonly kind: K,
      readonly data: Data[K],
    ) {
      super((messages[kind] as (data: Data[K]) => string)(data));
      this.name = "CoreError";
    }
  }

  export function must<K extends Kind>(
    ok: boolean,
    kind: K,
    data: Data[K],
  ): asserts ok {
    if (!ok) throw new Error(kind, data);
  }

  export const is = <K extends Kind>(e: unknown, kind: K): e is Error<K> =>
    e instanceof Error && e.kind === kind;
}
