import type { Store } from "./store";

export namespace Task {
  export type Op = "tail" | "scan";

  export type State = {
    cursor: string | null;
    wait: number | null;
    done: number | null;
  };

  export type Tasks = { [K in Op]: State };

  type Row = State & { op: Op };

  export function get(at: Store.Scope): Tasks {
    const rows = at.db
      .query<
        Row,
        [number]
      >("select op, cursor, wait, done from task where source = ?")
      .all(at.source);
    const state = (op: Op): State => {
      const row = rows.find((r) => r.op === op);
      return {
        cursor: row?.cursor ?? null,
        wait: row?.wait ?? null,
        done: row?.done ?? null,
      };
    };
    return { tail: state("tail"), scan: state("scan") };
  }

  export function set(at: Store.Scope, op: Op, patch: Partial<State>): void {
    const next = { ...get(at)[op], ...patch };
    at.db
      .query<
        unknown,
        [number, Op, string | null, number | null, number | null]
      >("insert or replace into task (source, op, cursor, wait, done) values (?, ?, ?, ?, ?)")
      .run(at.source, op, next.cursor, next.wait, next.done);
  }
}
