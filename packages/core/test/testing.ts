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
        clock: d.clock,
        signal: halt.signal,
      },
    };
  }

  export type Fake = { url: string; hits: string[]; stop: () => void };

  export type Zulip = {
    streams: { stream_id: number; name: string; web_public: boolean }[];
    users: { user_id: number; full_name: string; is_bot: boolean }[];
    messages: ({ id: number; stream_id: number } & Record<string, unknown>)[];
    auth?: { email: string; key: string };
  };

  type Term = { operator: string; operand: unknown; negated?: boolean };

  const refuse = (status: number, msg: string) =>
    Response.json({ result: "error", msg }, { status });

  const basic = (auth: { email: string; key: string }) =>
    `Basic ${btoa(`${auth.email}:${auth.key}`)}`;

  // As strict as the server: /api/v1 wants Basic auth, and /json is for
  // spectators, whose message queries must narrow to web-public channels.
  // Hits read "<root> users" and "<root> messages <channels> <anchor>".
  export function zulip(state: Zulip): Fake {
    const hits: string[] = [];
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        const path = /^\/(json|api\/v1)(\/\w+)$/.exec(url.pathname);
        if (path === null) return refuse(404, "no such route");
        const [, root, route] = path;
        const api = root === "api/v1";
        if (
          api &&
          (state.auth === undefined ||
            req.headers.get("authorization") !== basic(state.auth))
        )
          return refuse(401, "unauthorized");
        if (route === "/users") {
          hits.push(`${root} users`);
          return Response.json({
            result: "success",
            msg: "",
            members: state.users,
          });
        }
        if (route !== "/messages") return refuse(404, "no such route");
        const q = url.searchParams;
        const narrow = JSON.parse(q.get("narrow") ?? "[]") as Term[];
        const channels = narrow.find(
          (t) =>
            (t.operator === "channels" || t.operator === "streams") &&
            t.negated !== true,
        )?.operand;
        if (!api && channels !== "web-public")
          return refuse(401, "unauthorized");
        if (channels !== "public" && channels !== "web-public")
          return refuse(400, "the fake serves only channels narrows");
        const anchor = q.get("anchor") ?? "";
        const before = Number(q.get("num_before") ?? 0);
        const after = Number(q.get("num_after") ?? 0);
        if (!/^\d+$/.test(anchor)) return refuse(400, "bad anchor");
        if (before + after > 5000) return refuse(400, "too many messages");
        hits.push(`${root} messages ${channels} ${anchor}`);
        const open = new Set(
          state.streams
            .filter((s) => channels === "public" || s.web_public)
            .map((s) => s.stream_id),
        );
        const all = state.messages
          .filter((m) => open.has(m.stream_id))
          .toSorted((a, b) => a.id - b.id);
        const at = Number(anchor);
        const older =
          before === 0 ? [] : all.filter((m) => m.id < at).slice(-before);
        const here =
          q.get("include_anchor") === "false"
            ? []
            : all.filter((m) => m.id === at);
        const newer = all.filter((m) => m.id > at).slice(0, after);
        const html = q.get("apply_markdown") !== "false";
        return Response.json({
          result: "success",
          msg: "",
          messages: [...older, ...here, ...newer].map((m) =>
            html && typeof m.content === "string"
              ? { ...m, content: `<p>${m.content}</p>` }
              : m,
          ),
          found_anchor: here.length === 1,
          found_oldest: older.length < before,
          found_newest: newer.length < after,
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

  type Spent = { refused: boolean; headers: Record<string, string> };

  const unmetered: Spent = { refused: false, headers: {} };

  function spend(meter: Meter): Spent {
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
    return { refused, headers };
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
        const { refused, headers } =
          meter === undefined ? unmetered : spend(meter);
        if (refused)
          return Response.json({ message: "M" }, { status: 403, headers });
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

  type Node = Record<string, unknown>;

  export type Reply = Node & { id: string; databaseId: number };

  export type Comment = Reply & { replies: Reply[] };

  // Its key stands for the hidden time discussions are ordered by.
  export type Discussion = Node & {
    id: string;
    number: number;
    key: number;
    comments: Comment[];
  };

  export type Discussions = { discussions: Discussion[]; missing?: boolean };

  type Vars = Record<string, unknown>;

  // A discussion's comments and a comment's replies are paged by offset.
  function window<T>(rows: T[], first: number, after: unknown) {
    const from = after === null || after === undefined ? 0 : Number(after);
    const nodes = rows.slice(from, from + first);
    return {
      pageInfo: {
        hasNextPage: from + first < rows.length,
        endCursor: nodes.length === 0 ? null : String(from + nodes.length),
      },
      nodes,
    };
  }

  function commented(comments: Comment[], v: Vars, first: number) {
    const page = window(comments, first, v.after);
    return {
      ...page,
      nodes: page.nodes.map(({ replies, ...comment }) => ({
        ...comment,
        replies: window(replies, Number(v.replies), null),
      })),
    };
  }

  // Discussions are paged after a cursor of their key and number, which
  // reads "<key>/<number>". GraphQL wants a token, and refuses a spent quota
  // with a 200. Hits read "discussions <after>", "comments <number> <after>",
  // "replies <id> <after>" and "refused".
  export function discussions(state: Discussions, meter?: Meter): Fake {
    const hits: string[] = [];
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        if (req.headers.get("authorization") !== "Bearer T")
          return Response.json({ message: "M" }, { status: 401 });
        const { variables: v } = (await req.json()) as { variables: Vars };
        const { refused, headers } =
          meter === undefined ? unmetered : spend(meter);
        const reply = (body: unknown) => Response.json(body, { headers });
        if (refused) {
          hits.push("refused");
          return reply({ errors: [{ type: "RATE_LIMITED", message: "M" }] });
        }
        const after = (v.after as string | null) ?? "-";
        if (v.owner !== undefined) {
          hits.push(`discussions ${after}`);
          if (state.missing === true)
            return reply({
              data: { repository: null },
              errors: [{ type: "NOT_FOUND", message: "no such repository" }],
            });
          const [key, number] =
            after === "-" ? [] : after.split("/").map(Number);
          const rows = state.discussions
            .toSorted((a, b) => a.key - b.key || a.number - b.number)
            .filter(
              (d) =>
                key === undefined ||
                d.key > key ||
                (d.key === key && d.number > number!),
            );
          const nodes = rows.slice(0, Number(v.first));
          const last = nodes.at(-1);
          return reply({
            data: {
              repository: {
                discussions: {
                  pageInfo: {
                    hasNextPage: rows.length > nodes.length,
                    endCursor:
                      last === undefined ? null : `${last.key}/${last.number}`,
                  },
                  nodes: nodes.map(({ key: _, comments, ...d }) => ({
                    ...d,
                    comments: commented(
                      comments,
                      { ...v, after: null },
                      Number(v.comments),
                    ),
                  })),
                },
              },
            },
          });
        }
        if ("replies" in v) {
          const d = state.discussions.find((d) => d.id === v.id)!;
          hits.push(`comments ${d.number} ${after}`);
          return reply({
            data: {
              node: { comments: commented(d.comments, v, Number(v.first)) },
            },
          });
        }
        const c = state.discussions
          .flatMap((d) => d.comments)
          .find((c) => c.id === v.id)!;
        hits.push(`replies ${c.databaseId} ${after}`);
        return reply({
          data: {
            node: { replies: window(c.replies, Number(v.first), v.after) },
          },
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

  // Like Firebase, an id it does not hold is a 200 with a null body.
  // Hits read "max" and "<id>".
  export function hn(state: Hn): Fake {
    const hits: string[] = [];
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const route = new URL(req.url).pathname;
        if (route === "/maxitem.json") {
          hits.push("max");
          return Response.json(state.max);
        }
        const id = /^\/item\/(\d+)\.json$/.exec(route)?.[1];
        if (id === undefined) return new Response(null, { status: 404 });
        hits.push(id);
        return Response.json(state.items[Number(id)] ?? null);
      },
    });
    return { url: server.url.origin, hits, stop: () => server.stop(true) };
  }

  // A topic is its record as the list gives it, holding its id at 1, and its
  // messages oldest first, each holding its id at [0][0][1].
  export type Groups = {
    group: string;
    topics: { record: unknown[]; messages: unknown[] }[];
    refused?: boolean;
  };

  type Frame = [string, string, string | null, null, null, unknown, string];

  // Like Groups, one endpoint answers every procedure, framed after its
  // prefix, and pages by an offset token, leaving it off the last page.
  // Hits read "topics <token>", "thread <id> <token>" and "refused".
  export function groups(state: Groups): Fake {
    const hits: string[] = [];
    const page = <T>(rows: T[], count: number, token: string | null) => {
      const from = token === null || token === "" ? 0 : Number(token);
      const to = from + count;
      return {
        rows: rows.slice(from, to),
        next: to < rows.length ? [String(to)] : [],
      };
    };
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname !== "/_/GroupsFrontendUi/data/batchexecute")
          return new Response(null, { status: 404 });
        const rpc = url.searchParams.get("rpcids")!;
        const form = new URLSearchParams(await req.text());
        const [[[name, raw]]] = JSON.parse(form.get("f.req")!) as [
          [[string, string]],
        ];
        const q = JSON.parse(raw) as unknown[];
        const frame = (payload: unknown, status: unknown = null): Frame => [
          "wrb.fr",
          name,
          payload === null ? null : JSON.stringify(payload),
          null,
          null,
          status,
          "generic",
        ];
        const reply = (f: Frame) =>
          new Response(`)]}'\n\n${JSON.stringify([f, ["di", 1]])}`, {
            headers: { "content-type": "application/json; charset=utf-8" },
          });
        const token = (q[rpc === "Dq0xse" ? 2 : 3] as string | null) || "-";
        if (
          state.refused === true ||
          q[0] !== `${state.group}@googlegroups.com`
        ) {
          hits.push("refused");
          return reply(frame(null, [3]));
        }
        if (rpc === "Dq0xse") {
          hits.push(`topics ${token}`);
          const p = page(state.topics, q[1] as number, q[2] as string);
          const rows = p.rows.map((t) => [
            t.record,
            [state.group, t.record[1], false, false, 0],
          ]);
          return reply(
            frame([
              [state.group],
              state.topics.length,
              rows.length === 0 ? null : rows,
              ...p.next,
            ]),
          );
        }
        const topic = state.topics.find((t) => t.record[1] === q[1])!;
        hits.push(`thread ${q[1]} ${token}`);
        const p = page(topic.messages, q[2] as number, q[3] as string | null);
        return reply(frame([[state.group], topic.record, p.rows, ...p.next]));
      },
    });
    return { url: server.url.origin, hits, stop: () => server.stop(true) };
  }
}
