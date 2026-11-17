import type { Clock } from "./clock";
import { Fail } from "./fail";
import type { Http } from "./http";
import { Limit } from "./limit";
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

  export type Options = { budget: number };

  export const defaults: Options = { budget: 200 };

  export type Page = { entries: number; bad: number; cursor: string | null };

  export type Events = { page?: (page: Page) => void };

  export type Counts = { pages: number; entries: number; bad: number };

  export type End =
    | { end: "done" }
    | { end: "budget" }
    | { end: "waiting"; until: number };

  export type Summary = Counts & End;

  export type Rebuilt = { entries: number; bad: number };

  export type Status = {
    threads: number;
    messages: number;
    bad: number;
    task: Task.State;
  };

  async function pump(
    d: Deps,
    o: Options,
    on: Events,
    counts: Counts,
  ): Promise<End> {
    const ctx = {
      ...d.at,
      http: d.http,
      clock: d.clock,
      gate: Limit.gate(d.source.limit),
    };
    for await (const page of d.source.tail(ctx, Task.get(d.at).cursor)) {
      const normal = d.source.normalize(d.at, page.entries);
      d.at.db.transaction(() => {
        Raw.put(d.at, page.entries, normal.bad);
        Store.write(d.at, normal.rows);
        Mark.set(d.at, page.marks);
        Task.set(d.at, { cursor: page.cursor });
      })();
      counts.pages += 1;
      counts.entries += page.entries.length;
      counts.bad += normal.bad.length;
      on.page?.({
        entries: page.entries.length,
        bad: normal.bad.length,
        cursor: page.cursor,
      });
      if (counts.pages >= o.budget) return { end: "budget" };
    }
    Task.set(d.at, { done: d.clock.now() });
    return { end: "done" };
  }

  export async function run(
    d: Deps,
    o: Options,
    on: Events = {},
  ): Promise<Summary> {
    const { bucket } = d.source.limit;
    const counts: Counts = { pages: 0, entries: 0, bad: 0 };
    const until = Limit.until(d.at.db, bucket, d.clock.now());
    if (until !== null) return { ...counts, end: "waiting", until };
    const end = await pump(d, o, on, counts).catch((error: unknown): End => {
      if (!Fail.is(error, "throttled")) throw error;
      Limit.hold(d.at.db, bucket, error.data.until);
      return { end: "waiting", until: error.data.until };
    });
    return { ...counts, ...end };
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
    task: Task.get(at),
  });
}
