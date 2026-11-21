export namespace Fail {
  export type Data = {
    "no-db": { file: string };
    unsynced: { source: string };
    "not-found": { what: "thread" | "message"; id: number | string };
    "not-in-thread": { id: number | string };
    "bad-query": { query: string; reason: string };
    "bad-since": { since: string };
    http: { method: string; url: string; reason: string };
    "bad-response": { method: string; url: string; reason: string };
    stopped: { method: string; url: string };
    "no-provider": { name: string; known: string[] };
    "no-replay": { provider: string };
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
    http: (d) => `${d.method} ${d.url} failed: ${d.reason}`,
    "bad-response": (d) =>
      `${d.method} ${d.url} returned something unexpected: ${d.reason}`,
    stopped: (d) => `stopped before ${d.method} ${d.url} finished`,
    "no-provider": (d) =>
      `no provider named ${d.name}; the known ones are ${d.known.join(", ")}`,
    "no-replay": (d) =>
      `${d.provider} keeps nothing to replay; its sources have to be fetched again`,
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
