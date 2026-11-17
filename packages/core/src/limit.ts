import type { Database } from "bun:sqlite";
import { Id } from "./id";

export namespace Limit {
  export type Rule = { bucket: string; gap: number; keep: number };

  export type Quota = { limit: number; remaining: number; reset: number };

  export type Gate = { rule: Rule; last: number | null; until: number | null };

  export type Hold = { bucket: string; until: number };

  export const bucket = (url: string, secret?: string): string =>
    secret === undefined
      ? new URL(url).host
      : `${new URL(url).host} ${Id.hash(secret)}`;

  export const gate = (rule: Rule): Gate => ({ rule, last: null, until: null });

  export const spent = (rule: Rule, quota: Quota): boolean =>
    quota.remaining <= quota.limit * rule.keep;

  export const pause = (gate: Gate, now: number): number =>
    Math.max(
      0,
      gate.last === null ? 0 : gate.last + gate.rule.gap - now,
      gate.until === null ? 0 : gate.until - now,
    );

  export function sent(gate: Gate, now: number): void {
    gate.last = now;
  }

  export function seen(gate: Gate, quota: Quota): void {
    gate.until = spent(gate.rule, quota) ? quota.reset : null;
  }

  export const until = (
    db: Database,
    bucket: string,
    now: number,
  ): number | null =>
    db
      .query<
        { until: number },
        [string, number]
      >("select until from limits where bucket = ? and until > ?")
      .get(bucket, now)?.until ?? null;

  export const held = (db: Database, now: number): Hold[] =>
    db
      .query<
        Hold,
        [number]
      >("select bucket, until from limits where until > ? order by bucket")
      .all(now);

  export function hold(db: Database, bucket: string, until: number): void {
    db.query<unknown, [string, number]>(
      "insert or replace into limits (bucket, until) values (?, ?)",
    ).run(bucket, until);
  }
}
