import type { Database } from "bun:sqlite";
import { Fail } from "./fail";
import { todo } from "./todo";

export namespace Search {
  export type Target = { name: string; db: Database };

  export type Head = {
    source: string;
    id: number;
    container: string | null;
    by: string | null;
    time: number | null;
    title: string | null;
    link: string | null;
    score: number | null;
    extra: string | null;
    gone: number;
    replies: number;
    snippet: string | null;
  };

  export type Hit = {
    id: number;
    by: string | null;
    time: number | null;
    replies: number;
    snippet: string;
  };

  export type Group = {
    source: string;
    thread: number | null;
    head: Head | null;
    hits: Hit[];
    total: number;
  };

  export type Threads = { rows: Head[]; total: number };

  export type Messages = { groups: Group[]; total: number; threads: number };

  export type Filter = {
    query: string;
    limit: number;
    since?: number;
    gone: boolean;
    bots: boolean;
  };

  export type ThreadOptions = Filter & { sort: "top" | "new"; min: number };

  export type In = { source: string; thread: number };

  export type MessageOptions = Filter & {
    sort: "top" | "rank" | "new";
    in?: In;
  };

  export const defaults = { limit: 20, per: 3, min: 0 };

  export const mark = { open: "«", close: "»" };

  const days = { d: 1, w: 7, m: 30, y: 365 } as const;

  export function since(raw: string, now: number): number {
    const span = /^(\d+)([dwmy])$/.exec(raw);
    const date = /^\d{4}(-\d{2}){0,2}$/.test(raw) ? Date.parse(raw) : NaN;
    const ms =
      span === null
        ? date
        : now - Number(span[1]) * days[span[2] as keyof typeof days] * 86400000;
    Fail.must(!Number.isNaN(ms), "bad-since", { since: raw });
    return ms;
  }

  export const query = (raw: string): string =>
    raw
      .split(/("[^"]*")/)
      .map((part, i) =>
        i % 2 === 1
          ? part
          : part
              .replace(/\b(and|or|not)\b/gi, (op) => op.toUpperCase())
              .replace(/\bnear\s*\(/gi, "NEAR("),
      )
      .join("");

  export const threads = (targets: Target[], o: ThreadOptions): Threads =>
    todo();

  export const messages = (targets: Target[], o: MessageOptions): Messages =>
    todo();
}
