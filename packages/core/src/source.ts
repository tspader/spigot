import { z } from "zod";
import type { Clock } from "./clock";
import type { Http } from "./http";
import type { Mark } from "./mark";
import type { Raw } from "./raw";
import type { Store } from "./store";

export namespace Source {
  export type Ctx = Store.Scope & { http: Http.Options; clock: Clock.Source };

  export type Page = {
    entries: Raw.Entry[];
    cursor: string | null;
    marks: Mark.Mark[];
  };

  export type Fetch = (ctx: Ctx, cursor: string | null) => AsyncIterable<Page>;

  export type Normal = { rows: Store.Rows; bad: Raw.Bad[] };

  export type Source = {
    tail: Fetch;
    scan?: Fetch;
    normalize: (at: Store.Scope, entries: Raw.Entry[]) => Normal;
  };

  export type Read =
    | { ok: true; rows: Partial<Store.Rows> }
    | { ok: false; reason: string };

  export type Reader = (body: unknown) => Read;

  export const reader =
    <T>(
      schema: z.ZodType<T>,
      rows: (value: T) => Partial<Store.Rows>,
    ): Reader =>
    (body) => {
      const result = schema.safeParse(body);
      return result.success
        ? { ok: true, rows: rows(result.data) }
        : { ok: false, reason: z.prettifyError(result.error) };
    };

  const unknown: Reader = () => ({ ok: false, reason: "unknown kind" });

  const unique = <T extends { id: number }>(rows: T[]): T[] => [
    ...new Map(rows.map((row) => [row.id, row])).values(),
  ];

  export function normalize(
    readers: Record<string, Reader>,
    entries: Raw.Entry[],
  ): Normal {
    const reads = entries.map((entry) => ({
      entry,
      read: (readers[entry.kind] ?? unknown)(entry.body),
    }));
    const rows = reads.flatMap(({ read }) => (read.ok ? [read.rows] : []));
    return {
      rows: {
        containers: unique(rows.flatMap((r) => r.containers ?? [])),
        authors: unique(rows.flatMap((r) => r.authors ?? [])),
        threads: unique(rows.flatMap((r) => r.threads ?? [])),
        messages: unique(rows.flatMap((r) => r.messages ?? [])),
      },
      bad: reads.flatMap(({ entry, read }) =>
        read.ok
          ? []
          : [{ kind: entry.kind, id: entry.id, reason: read.reason }],
      ),
    };
  }
}
