import type { Clock } from "./clock";
import { Fail } from "./fail";
import type { Http } from "./http";
import { Mark } from "./mark";
import { Raw } from "./raw";
import type { Source } from "./source";
import { Store } from "./store";
import { Task } from "./task";

export namespace Engine {
  export type Deps = {
    at: Store.Scope;
    source: Source.Source;
    http: Http.Options;
    clock: Clock.Source;
  };

  export type Options = { budget: number; every: number };

  export const defaults: Options = { budget: 200, every: 7 * 86_400_000 };

  export type Plan = { op: Task.Op; until: number | null };

  export type Page = {
    op: Task.Op;
    entries: number;
    bad: number;
    cursor: string | null;
  };

  export type Events = {
    plan?: (plan: Plan) => void;
    page?: (page: Page) => void;
  };

  export type Counts = { pages: number; entries: number; bad: number };

  export type End =
    | { end: "done" }
    | { end: "budget" }
    | { end: "waiting"; until: number };

  export type Summary = { op: Task.Op } & Counts & End;

  export type Rebuilt = { entries: number; bad: number };

  export type Status = {
    threads: number;
    messages: number;
    bad: number;
    tasks: Task.Tasks;
  };

  export function plan(
    tasks: Task.Tasks,
    scans: boolean,
    now: number,
    every: number,
  ): Plan {
    const { cursor, done } = tasks.scan;
    const due = cursor !== null || done === null || now - done >= every;
    const op: Task.Op = scans && due ? "scan" : "tail";
    const wait = tasks[op].wait;
    return { op, until: wait !== null && wait > now ? wait : null };
  }

  async function pump(
    d: Deps,
    o: Options,
    on: Events,
    op: Task.Op,
    cursor: string | null,
    counts: Counts,
  ): Promise<End> {
    const fetch = (op === "scan" ? d.source.scan : undefined) ?? d.source.tail;
    const ctx = { ...d.at, http: d.http, clock: d.clock };
    for await (const page of fetch(ctx, cursor)) {
      const normal = d.source.normalize(d.at, page.entries);
      d.at.db.transaction(() => {
        Raw.put(d.at, page.entries, normal.bad);
        Store.write(d.at, normal.rows);
        Mark.set(d.at, page.marks);
        Task.set(d.at, op, { cursor: page.cursor });
      })();
      counts.pages += 1;
      counts.entries += page.entries.length;
      counts.bad += normal.bad.length;
      on.page?.({
        op,
        entries: page.entries.length,
        bad: normal.bad.length,
        cursor: page.cursor,
      });
      if (counts.pages >= o.budget) return { end: "budget" };
    }
    Task.set(d.at, op, {
      ...(op === "scan" ? { cursor: null } : {}),
      wait: null,
      done: d.clock.now(),
    });
    return { end: "done" };
  }

  export async function run(
    d: Deps,
    o: Options,
    on: Events = {},
  ): Promise<Summary> {
    const tasks = Task.get(d.at);
    const planned = plan(
      tasks,
      d.source.scan !== undefined,
      d.clock.now(),
      o.every,
    );
    on.plan?.(planned);
    const { op, until } = planned;
    const counts: Counts = { pages: 0, entries: 0, bad: 0 };
    if (until !== null) return { op, ...counts, end: "waiting", until };
    const end = await pump(d, o, on, op, tasks[op].cursor, counts).catch(
      (error: unknown): End => {
        if (!Fail.is(error, "throttled")) throw error;
        Task.set(d.at, op, { wait: error.data.until });
        return { end: "waiting", until: error.data.until };
      },
    );
    return { op, ...counts, ...end };
  }

  export function rebuild(d: Pick<Deps, "at" | "source">): Rebuilt {
    const total: Rebuilt = { entries: 0, bad: 0 };
    d.at.db.transaction(() => {
      Store.clear(d.at);
      for (const entries of Raw.pages(d.at, 1000)) {
        const normal = d.source.normalize(d.at, entries);
        Raw.put(d.at, entries, normal.bad);
        Store.write(d.at, normal.rows);
        total.entries += entries.length;
        total.bad += normal.bad.length;
      }
    })();
    return total;
  }

  const count = (at: Store.Scope, table: "threads" | "messages") =>
    at.db
      .query<
        { n: number },
        [number]
      >(`select count(*) as n from ${table} where source = ?`)
      .get(at.source)!.n;

  export const status = (at: Store.Scope): Status => ({
    threads: count(at, "threads"),
    messages: count(at, "messages"),
    bad: Raw.bad(at).length,
    tasks: Task.get(at),
  });
}
