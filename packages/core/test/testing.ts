import { describe, test } from "bun:test";
import type { Database } from "bun:sqlite";
import path from "path";
import type { Clock } from "../src/clock";
import { Http } from "../src/http";
import { Limit } from "../src/limit";
import { Provider } from "../src/provider";
import type { Run } from "../src/run";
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

  export const dump = (at: Store.Scope): Store.Rows => ({
    containers: all(at, "containers"),
    authors: all(at, "authors"),
    threads: all(at, "threads"),
    messages: all(at, "messages"),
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
        signal: halt.signal,
      },
    };
  }

  export type Fake = { url: string; hits: string[]; stop: () => void };

  export type Zulip = {
    streams: { stream_id: number; name: string }[];
    users: { user_id: number; full_name: string; is_bot: boolean }[];
    messages: { id: number; stream_id: number; subject: string }[];
    unserved?: { id: number; stream_id: number; subject: string }[];
  };

  type Narrow = { operator: string; operand: string | number }[];

  const operand = (narrow: Narrow, operator: string) =>
    narrow.find((term) => term.operator === operator)?.operand;

  export function zulip(state: Zulip): Fake {
    const hits: string[] = [];
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        const route = url.pathname.replace("/api/v1", "");
        const topics = /^\/users\/me\/(\d+)\/topics$/.exec(route);
        if (route === "/users") {
          hits.push("users");
          return Response.json({ result: "success", members: state.users });
        }
        if (route === "/streams") {
          hits.push("streams");
          return Response.json({ result: "success", streams: state.streams });
        }
        if (topics !== null) {
          hits.push(`topics ${topics[1]}`);
          const newest = new Map<string, number>();
          for (const m of [...state.messages, ...(state.unserved ?? [])])
            if (m.stream_id === Number(topics[1]))
              newest.set(m.subject, Math.max(newest.get(m.subject) ?? 0, m.id));
          return Response.json({
            result: "success",
            topics: [...newest].map(([name, max_id]) => ({ name, max_id })),
          });
        }
        const narrow = JSON.parse(
          url.searchParams.get("narrow") ?? "[]",
        ) as Narrow;
        const stream = operand(narrow, "channel");
        const topic = operand(narrow, "topic");
        const anchor = Number(url.searchParams.get("anchor"));
        const count = Number(url.searchParams.get("num_after"));
        hits.push(`messages ${stream} ${topic} ${anchor}`);
        const after = state.messages
          .filter(
            (m) =>
              m.stream_id === stream && m.subject === topic && m.id > anchor,
          )
          .toSorted((a, b) => a.id - b.id);
        return Response.json({
          result: "success",
          messages: after.slice(0, count),
          found_newest: after.length <= count,
        });
      },
    });
    return { url: server.url.origin, hits, stop: () => server.stop(true) };
  }

  type Row = { updated_at: string; key?: string } & Record<string, unknown>;

  export type Github = {
    issues: (Row & { number: number })[];
    comments: (Row & { id: number })[];
  };

  export type Meter = {
    clock: Clock.Source;
    limit: number;
    remaining: number;
    reset: number;
    window: number;
    low: number;
    times: number[];
  };

  export const meter = (
    clock: Clock.Source,
    quota: { limit: number; remaining: number; reset: number },
  ): Meter => ({
    clock,
    ...quota,
    window: 3_600_000,
    low: quota.remaining,
    times: [],
  });

  function spend(meter: Meter): Response | Record<string, string> {
    const now = meter.clock.now();
    meter.times.push(now);
    if (now >= meter.reset) {
      meter.remaining = meter.limit;
      meter.reset = now + meter.window;
    }
    const refused = meter.remaining === 0;
    meter.remaining -= refused ? 0 : 1;
    meter.low = Math.min(meter.low, meter.remaining);
    const headers = {
      "x-ratelimit-limit": String(meter.limit),
      "x-ratelimit-remaining": String(meter.remaining),
      "x-ratelimit-reset": String(meter.reset / 1000),
    };
    return refused
      ? Response.json({ message: "M" }, { status: 403, headers })
      : headers;
  }

  export function github(state: Github, meter?: Meter): Fake {
    const hits: string[] = [];
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        const comments = url.pathname.endsWith("/issues/comments");
        const since = url.searchParams.get("since");
        const page = Number(url.searchParams.get("page") ?? "1");
        const count = Number(url.searchParams.get("per_page"));
        hits.push(
          `${comments ? "comments" : "issues"} ${since ?? "-"} ${page}`,
        );
        const headers = meter === undefined ? {} : spend(meter);
        if (headers instanceof Response) return headers;
        const rows: Row[] = comments
          ? state.comments.toSorted((a, b) => a.id - b.id)
          : state.issues.toSorted((a, b) => a.number - b.number);
        const key = (row: Row) => row.key ?? row.updated_at;
        const after = rows
          .filter((row) => since === null || key(row) >= since)
          .toSorted((a, b) => key(a).localeCompare(key(b)));
        return Response.json(after.slice((page - 1) * count, page * count), {
          headers,
        });
      },
    });
    return { url: server.url.origin, hits, stop: () => server.stop(true) };
  }

  export type Imessage = {
    conversations: { id: string }[];
    messages: { id: number; conversationId: string }[];
  };

  export function imessage(state: Imessage): Fake {
    const hits: string[] = [];
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        const route = /^\/api\/conversations\/([^/]+)\/messages$/.exec(
          url.pathname,
        );
        if (route === null) {
          hits.push("conversations");
          return Response.json(state.conversations);
        }
        const id = decodeURIComponent(route[1]!);
        const before = url.searchParams.get("before");
        const count = Number(url.searchParams.get("limit"));
        hits.push(`messages ${id} ${before ?? "-"}`);
        const older = state.messages
          .filter(
            (m) =>
              m.conversationId === id &&
              (before === null || m.id < Number(before)),
          )
          .toSorted((a, b) => a.id - b.id);
        return Response.json(older.slice(-count));
      },
    });
    return { url: server.url.origin, hits, stop: () => server.stop(true) };
  }

  export type Hn = { items: Record<number, unknown>; max: number };

  export function hn(state: Hn): Fake {
    const hits: string[] = [];
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const route = new URL(req.url).pathname;
        hits.push(route);
        if (route === "/maxitem.json") return Response.json(state.max);
        const id = Number(/^\/item\/(\d+)\.json$/.exec(route)?.[1]);
        return Response.json(state.items[id] ?? null);
      },
    });
    return { url: server.url.origin, hits, stop: () => server.stop(true) };
  }
}
