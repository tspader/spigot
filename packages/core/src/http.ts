import type { Clock } from "./clock";
import { Fail } from "./fail";
import { Limit } from "./limit";

export namespace Http {
  export type Options = {
    tries: number;
    delay: number;
    timeout: number;
    patience: number;
  };

  export const defaults: Options = {
    tries: 7,
    delay: 300,
    timeout: 20_000,
    patience: 60_000,
  };

  export type Ctx = { http: Options; clock: Clock.Source; gate: Limit.Gate };

  export type Request = { url: string; headers?: Record<string, string> };

  export type Reply = { status: number; headers: Headers };

  const minute = 60_000;

  export function wait(reply: Reply, now: number): number | null {
    if (reply.status !== 429 && reply.status !== 403) return null;
    const after = reply.headers.get("retry-after");
    if (after !== null) return Number(after) * 1000;
    if (reply.headers.get("x-ratelimit-remaining") === "0")
      return Math.max(
        0,
        Number(reply.headers.get("x-ratelimit-reset")) * 1000 - now,
      );
    return reply.status === 429 ? minute : null;
  }

  export function quota(reply: Reply): Limit.Quota | null {
    const limit = reply.headers.get("x-ratelimit-limit");
    const remaining = reply.headers.get("x-ratelimit-remaining");
    const reset = reply.headers.get("x-ratelimit-reset");
    if (limit === null || remaining === null || reset === null) return null;
    return {
      limit: Number(limit),
      remaining: Number(remaining),
      reset: Number(reset) * 1000,
    };
  }

  type Got =
    | { kind: "ok"; value: unknown }
    | { kind: "bad"; reason: string }
    | { kind: "fatal"; reason: string }
    | { kind: "retry"; reason: string }
    | { kind: "wait"; ms: number };

  const parse = (text: string): Got => {
    try {
      return { kind: "ok", value: JSON.parse(text) };
    } catch {
      return { kind: "bad", reason: "the body is not json" };
    }
  };

  async function read(ctx: Ctx, res: Response): Promise<Got> {
    const left = quota(res);
    if (left !== null) Limit.seen(ctx.gate, left);
    const ms = wait(res, ctx.clock.now());
    if (ms !== null) return { kind: "wait", ms };
    if (res.status >= 500)
      return { kind: "retry", reason: `status ${res.status}` };
    if (!res.ok) return { kind: "fatal", reason: `status ${res.status}` };
    return parse(await res.text());
  }

  const once = (ctx: Ctx, request: Request) =>
    fetch(request.url, {
      headers: request.headers,
      signal: AbortSignal.timeout(ctx.http.timeout),
    })
      .then((res) => read(ctx, res))
      .catch((error: Error): Got => ({ kind: "retry", reason: error.message }));

  async function attempt(
    ctx: Ctx,
    request: Request,
    n: number,
  ): Promise<unknown> {
    const { url } = request;
    const { clock, gate, http: o } = ctx;
    const now = clock.now();
    if (gate.until !== null && gate.until - now > o.patience)
      throw new Fail.Error("throttled", { url, until: gate.until });
    await clock.sleep(Limit.pause(gate, now));
    Limit.sent(gate, clock.now());
    const got = await once(ctx, request);
    if (got.kind === "ok") return got.value;
    if (got.kind === "bad")
      throw new Fail.Error("bad-response", { url, reason: got.reason });
    if (got.kind === "fatal")
      throw new Fail.Error("http", { url, reason: got.reason });
    const last = n + 1 >= o.tries;
    if (got.kind === "wait" && (last || got.ms > o.patience))
      throw new Fail.Error("throttled", { url, until: clock.now() + got.ms });
    if (got.kind === "retry" && last)
      throw new Fail.Error("http", { url, reason: got.reason });
    await clock.sleep(got.kind === "wait" ? got.ms : o.delay * 2 ** n);
    return attempt(ctx, request, n + 1);
  }

  export const json = (ctx: Ctx, request: Request): Promise<unknown> =>
    attempt(ctx, request, 0);
}
