import type { Database } from "bun:sqlite";
import { todo } from "./todo";

export namespace Task {
  export type Op = "tail" | "scan";

  export type State = {
    cursor: string | null;
    wait: number | null;
    done: number | null;
  };

  export type Tasks = { [K in Op]: State };

  export const get = (db: Database): Tasks => todo();

  export const set = (db: Database, op: Op, patch: Partial<State>): void =>
    todo();
}
