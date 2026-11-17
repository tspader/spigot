import type { Store } from "./store";

export namespace Task {
  export type State = { cursor: string | null; done: number | null };

  export const get = (at: Store.Scope): State =>
    at.db
      .query<State, [number]>("select cursor, done from task where source = ?")
      .get(at.source) ?? { cursor: null, done: null };

  export function set(at: Store.Scope, patch: Partial<State>): void {
    const next = { ...get(at), ...patch };
    at.db
      .query<
        unknown,
        [number, string | null, number | null]
      >("insert or replace into task (source, cursor, done) values (?, ?, ?)")
      .run(at.source, next.cursor, next.done);
  }
}
