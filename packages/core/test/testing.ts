import { describe, test } from "bun:test";
import type { Database } from "bun:sqlite";
import path from "path";
import type { Clock } from "../src/clock";
import { Http } from "../src/http";
import { Limit } from "../src/limit";
import { Provider } from "../src/provider";
import type { Run } from "../src/run";
import type { Snippet } from "../src/snippet";
import { Store } from "../src/store";

export namespace Testing {
  export type Outcome<T, E> = { value: T | undefined; error: E | undefined };
  export type Class<E> = Function & { prototype: E };

  const is = <E>(error: unknown, Error: Class<E>): error is E =>
    error instanceof Error;

  export const outcome = <T, E>(
    fn: () => T | Promise<T>,
    Error: Class<E>,
  ): Promise<Outcome<T, E>> =>
    Promise.resolve()
      .then(fn)
      .then(
        (value) => ({ value, error: undefined }),
        (error: unknown) => {
          if (is(error, Error)) return { value: undefined, error };
          throw error;
        },
      );

  export function each<T extends { name: string }>(
    suite: string,
    tests: T[],
    run: (it: T) => void | Promise<void>,
  ) {
    describe(suite, () => {
      for (const it of tests) test(it.name, () => run(it));
    });
  }

  export const tmp = path.join(
    import.meta.dirname,
    "..",
    "..",
    "..",
    ".tmp",
    "core",
  );

  export const epoch = Date.parse("2026-01-01T00:00:00.000Z");

  // A snippet line written with «» around its hits and … at a clipped end.
  export function line(text: string): Snippet.Line {
    const head = text.startsWith("…");
    const tail = text.endsWith("…");
    const body = text.slice(head ? 1 : 0, tail ? -1 : undefined);
    return {
      spans: body
        .split(/(«[^»]*»)/)
        .filter((part) => part !== "")
        .map((part) =>
          part.startsWith("«")
            ? { text: part.slice(1, -1), hit: true }
            : { text: part, hit: false },
        ),
      head,
      tail,
    };
  }

  export function clock(): Clock.Source {
    const state = { now: epoch };
    return {
      now: () => state.now,
      sleep: async (ms) => {
        state.now += ms;
      },
    };
  }

  export const http: Http.Options = { tries: 2, delay: 0, timeout: 100 };

  export const open: Limit.Pace = { gap: 0, keep: 0 };

  export const deps = (
    signal: AbortSignal = new AbortController().signal,
  ): Run.Deps => ({ http, clock: clock(), gates: Limit.gates(), signal });

  export const client = (
    pace: Limit.Pace = open,
    d: Run.Deps = deps(),
  ): Http.Client =>
    Http.client({
      options: d.http,
      clock: d.clock,
      gates: d.gates,
      pace,
      signal: d.signal,
    });

  export const thread = (
    row: Partial<Store.Thread> & { id: Store.Id },
  ): Store.Thread => ({
    container: null,
    author: null,
    time: null,
    title: null,
    text: null,
    link: null,
    ...row,
  });

  export const message = (
    row: Partial<Store.Message> & { id: Store.Id },
  ): Store.Message => ({
    thread: null,
    parent: null,
    author: null,
    time: null,
    text: null,
    ...row,
  });

  export const rows = (r: Partial<Store.Rows> = {}): Store.Rows => ({
    containers: [],
    authors: [],
    threads: [],
    messages: [],
    facts: [],
    ...r,
  });

  export function scope(
    r: Partial<Store.Rows> = {},
    name = "a",
    db: Database = Store.open(":memory:"),
  ): Store.Scope {
    const at = Store.enroll(db, name);
    Store.write(at, rows(r));
    return at;
  }

  type Stored = { source: number; key?: number };

  const all = <T>(at: Store.Scope, table: string): T[] =>
    at.db
      .query<T & Stored, [number]>(
        `select * from ${table} where source = ? order by id`,
      )
      .all(at.source)
      .map(({ source: _, key: __, ...row }) => row as unknown as T);

  // The facts held about a source's rows, threads before messages and each
  // in id order, with only what was said of each.
  export const facts = (at: Store.Scope): Store.Fact[] =>
    [
      `select t.id as thread, f.score, f.hidden, f.deleted
       from threads_facts f join threads t on t.key = f.key
       where t.source = ? order by t.id`,
      `select m.id as message, f.hidden, f.deleted, f.rank, f.replies
       from messages_facts f join messages m on m.key = f.key
       where m.source = ? order by m.id`,
    ].flatMap((sql) =>
      at.db
        .query<Record<string, unknown>, [number]>(sql)
        .all(at.source)
        .map(
          (row) =>
            Object.fromEntries(
              Object.entries(row).filter(([, value]) => value !== null),
            ) as Store.Fact,
        ),
    );

  export const dump = (at: Store.Scope): Store.Rows => ({
    containers: all(at, "containers"),
    authors: all(at, "authors"),
    threads: all(at, "threads"),
    messages: all(at, "messages"),
    facts: facts(at),
  });

  export const ids = (at: Store.Scope, table: keyof Store.Rows): Store.Id[] =>
    all<{ id: Store.Id }>(at, table).map((r) => r.id);

  export type Bench<C> = {
    ctx: Provider.Ctx<C>;
    at: Store.Scope;
    emitted: Store.Batch[];
  };

  // A provider's ctx over an in-memory index and file. `stop` aborts the run
  // once that many batches have been emitted.
  export function bench<C>(
    provider: Provider.Provider<C>,
    config: C,
    o: { stop?: number; name?: string } = {},
  ): Bench<C> {
    const halt = new AbortController();
    const d = deps(halt.signal);
    const at = Store.enroll(Store.open(":memory:"), o.name ?? "a");
    const emitted: Store.Batch[] = [];
    return {
      at,
      emitted,
      ctx: {
        config,
        db: Provider.open(":memory:"),
        emit: (batch) => {
          Store.write(at, batch);
          emitted.push(batch);
          if (emitted.length === o.stop) halt.abort();
        },
        http: client(provider.pace ?? open, d),
        clock: d.clock,
        signal: halt.signal,
      },
    };
  }

  export type Fake = { url: string; hits: string[]; stop: () => void };
}
