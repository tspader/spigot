import type { Clock } from "./clock";
import { Fail } from "./fail";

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

  async function read(res: Response, now: number): Promise<Got> {
    const ms = wait(res, now);
    if (ms !== null) return { kind: "wait", ms };
    if (res.status >= 500)
      return { kind: "retry", reason: `status ${res.status}` };
    if (!res.ok) return { kind: "fatal", reason: `status ${res.status}` };
    return parse(await res.text());
  }

  const once = (clock: Clock.Source, o: Options, request: Request) =>
    fetch(request.url, {
      headers: request.headers,
      signal: AbortSignal.timeout(o.timeout),
    })
      .then((res) => read(res, clock.now()))
      .catch((error: Error): Got => ({ kind: "retry", reason: error.message }));

  async function attempt(
    clock: Clock.Source,
    o: Options,
    request: Request,
    n: number,
  ): Promise<unknown> {
    const { url } = request;
    const got = await once(clock, o, request);
    if (got.kind === "ok") return got.value;
    if (got.kind === "bad")
      throw new Fail.Error("bad-response", { url, reason: got.reason });
    if (got.kind === "fatal")
      throw new Fail.Error("http", { url, reason: got.reason });
    if (got.kind === "wait" && got.ms > o.patience)
      throw new Fail.Error("throttled", { url, until: clock.now() + got.ms });
    if (n + 1 >= o.tries)
      throw new Fail.Error("http", {
        url,
        reason: got.kind === "wait" ? "still rate limited" : got.reason,
      });
    await Bun.sleep(got.kind === "wait" ? got.ms : o.delay * 2 ** n);
    return attempt(clock, o, request, n + 1);
  }

  export const json = (
    clock: Clock.Source,
    o: Options,
    request: Request,
  ): Promise<unknown> => attempt(clock, o, request, 0);
}
