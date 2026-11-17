import type { Clock } from "./clock";
import { Fail } from "./fail";
import { Limit } from "./limit";

export namespace Http {
  export type Options = { tries: number; delay: number; timeout: number };

  export const defaults: Options = { tries: 7, delay: 300, timeout: 20_000 };

  export type Deps = {
    options: Options;
    clock: Clock.Source;
    gates: Limit.Gates;
    pace: Limit.Pace;
    signal: AbortSignal;
  };

  export type Request = { url: string; headers?: Record<string, string> };

  export type Client = { json: (request: Request) => Promise<unknown> };

  export type Reply = { status: number; headers: Headers };

  const minute = 60_000;

  export function wait(reply: Reply, now: number): number | null {
    if (reply.status !== 429 && reply.status !== 403) return null;
    const after = reply.headers.get("retry-after");
    if (after !== null) return Number(after) * 1000;
    if (reply.headers.get("x-ratelimit-remaining") === "0") {
      const ms = Number(reply.headers.get("x-ratelimit-reset")) * 1000 - now;
      return ms > 0 ? ms : minute;
    }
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

  async function read(d: Deps, gate: Limit.Gate, res: Response): Promise<Got> {
    const left = quota(res);
    if (left !== null) Limit.seen(gate, left);
    const ms = wait(res, d.clock.now());
    if (ms !== null) return { kind: "wait", ms };
    if (res.status >= 500)
      return { kind: "retry", reason: `status ${res.status}` };
    if (!res.ok) return { kind: "fatal", reason: `status ${res.status}` };
    return parse(await res.text());
  }

  const once = (d: Deps, gate: Limit.Gate, request: Request) =>
    fetch(request.url, {
      headers: request.headers,
      signal: AbortSignal.any([
        d.signal,
        AbortSignal.timeout(d.options.timeout),
      ]),
    })
      .then((res) => read(d, gate, res))
      .catch((error: Error): Got => ({ kind: "retry", reason: error.message }));

  // Every wait ends early when the run is stopped.
  function rest(d: Deps, url: string, ms: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const stop = () => reject(new Fail.Error("stopped", { url }));
      if (d.signal.aborted) return stop();
      if (ms <= 0) return resolve();
      d.signal.addEventListener("abort", stop, { once: true });
      void d.clock.sleep(ms, d.signal).then(() => {
        d.signal.removeEventListener("abort", stop);
        resolve();
      });
    });
  }

  // A rate limit is waited out however long it is and never uses up a try.
  async function json(d: Deps, request: Request): Promise<unknown> {
    const { url } = request;
    const gate = Limit.gate(
      d.gates,
      Limit.bucket(url, request.headers?.authorization),
      d.pace,
    );
    const state = { n: 0 };
    while (true) {
      await rest(d, url, Limit.reserve(gate, d.clock.now()));
      const got = await once(d, gate, request);
      if (got.kind === "ok") return got.value;
      if (got.kind === "bad")
        throw new Fail.Error("bad-response", { url, reason: got.reason });
      if (got.kind === "fatal")
        throw new Fail.Error("http", { url, reason: got.reason });
      if (got.kind === "wait") {
        await rest(d, url, got.ms);
        continue;
      }
      if (d.signal.aborted) throw new Fail.Error("stopped", { url });
      state.n += 1;
      if (state.n >= d.options.tries)
        throw new Fail.Error("http", { url, reason: got.reason });
      await rest(d, url, d.options.delay * 2 ** (state.n - 1));
    }
  }

  export const client = (d: Deps): Client => ({
    json: (request) => json(d, request),
  });
}
