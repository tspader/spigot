import type { Database } from "bun:sqlite";
import type { Clock } from "./clock";
import type { Http } from "./http";
import type { Source } from "./source";
import type { Task } from "./task";
import { todo } from "./todo";

export namespace Engine {
  export type Deps = {
    db: Database;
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
    | { end: "done"; swept: number }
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

  export const plan = (
    tasks: Task.Tasks,
    scans: boolean,
    now: number,
    every: number,
  ): Plan => todo();

  export const run = (d: Deps, o: Options, on: Events = {}): Promise<Summary> =>
    todo();

  export const rebuild = (d: Pick<Deps, "db" | "source">): Rebuilt => todo();

  export const status = (db: Database): Status => todo();
}
