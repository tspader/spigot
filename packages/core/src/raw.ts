import type { Database } from "bun:sqlite";
import { todo } from "./todo";

export namespace Raw {
  export type Entry = { kind: string; id: number; body: unknown };

  export type Bad = { kind: string; id: number; reason: string };

  export const put = (db: Database, entries: Entry[], bad: Bad[]): void =>
    todo();

  export const pages = (db: Database, size: number): Iterable<Entry[]> =>
    todo();

  export const bad = (db: Database): Bad[] => todo();
}
