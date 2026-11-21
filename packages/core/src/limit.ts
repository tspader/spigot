export namespace Limit {
  export type Pace = { gap: number; keep: number };

  export type Quota = { limit: number; remaining: number; reset: number };

  export type Gate = { pace: Pace; last: number | null; until: number | null };

  export type Gates = Map<string, Gate>;

  export const pace: Pace = { gap: 1000, keep: 0.2 };

  // A quota belongs to a host and a credential, whichever sources share them.
  // A host that keeps more than one quota for a credential names them apart.
  export function bucket(url: string, secret?: string, name?: string): string {
    const host = new URL(url).host;
    const at = name === undefined ? host : `${host}/${name}`;
    return secret === undefined ? at : `${at} ${secret}`;
  }

  export const gates = (): Gates => new Map();

  export function gate(gates: Gates, bucket: string, pace: Pace): Gate {
    const held = gates.get(bucket);
    if (held !== undefined) return held;
    const made: Gate = { pace, last: null, until: null };
    gates.set(bucket, made);
    return made;
  }

  export const spent = (pace: Pace, quota: Quota): boolean =>
    quota.remaining <= quota.limit * pace.keep;

  // Claims the next send time and returns how long to wait for it, so
  // concurrent callers on one gate are spaced instead of sent together.
  export function reserve(gate: Gate, now: number): number {
    const at = Math.max(
      now,
      gate.last === null ? now : gate.last + gate.pace.gap,
      gate.until ?? now,
    );
    gate.last = at;
    return at - now;
  }

  export function seen(gate: Gate, quota: Quota): void {
    gate.until = spent(gate.pace, quota) ? quota.reset : null;
  }
}
