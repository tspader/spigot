import { z } from "zod";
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

  // A request with a body is a POST. A host that keeps more than one quota
  // for a credential names the one a request counts against as its bucket.
  // A host that guards its json against being run as a script puts a prefix
  // in front of it, which the request names to have it cut off.
  export type Request = {
    url: string;
    headers?: Record<string, string>;
    body?: string;
    bucket?: string;
    prefix?: string;
  };

  export const method = (request: Request): string =>
    request.body === undefined ? "GET" : "POST";

  // Json is whatever the host answered; read is that answer in the shape its
  // caller expects.
  export type Client = {
    json: (request: Request) => Promise<unknown>;
    read: <T>(request: Request, schema: z.ZodType<T>) => Promise<T>;
  };

  // An answer that is not in the shape its caller reads is the request's
  // bad response, whichever layer of the answer it was found in.
  export function shaped<T>(
    schema: z.ZodType<T>,
    value: unknown,
    request: Request,
  ): T {
    const result = schema.safeParse(value);
    if (result.success) return result.data;
    throw new Fail.Error("bad-response", {
      method: method(request),
      url: request.url,
      reason: z.prettifyError(result.error),
    });
  }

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

  const parse = (text: string, prefix = ""): Got => {
    if (!text.startsWith(prefix))
      return {
        kind: "bad",
        reason: `the body does not start with ${JSON.stringify(prefix)}`,
      };
    try {
      return { kind: "ok", value: JSON.parse(text.slice(prefix.length)) };
    } catch {
      return { kind: "bad", reason: "the body is not json" };
    }
  };

  async function read(
    d: Deps,
    gate: Limit.Gate,
    res: Response,
    prefix?: string,
  ): Promise<Got> {
    const left = quota(res);
    if (left !== null) Limit.seen(gate, left);
    const ms = wait(res, d.clock.now());
    if (ms !== null) return { kind: "wait", ms };
    if (res.status >= 500)
      return { kind: "retry", reason: `status ${res.status}` };
    if (!res.ok) return { kind: "fatal", reason: `status ${res.status}` };
    return parse(await res.text(), prefix);
  }

  const once = (d: Deps, gate: Limit.Gate, request: Request) =>
    fetch(request.url, {
      method: method(request),
      headers: request.headers,
      body: request.body,
      signal: AbortSignal.any([
        d.signal,
        AbortSignal.timeout(d.options.timeout),
      ]),
    })
      .then((res) => read(d, gate, res, request.prefix))
      .catch((error: Error): Got => ({ kind: "retry", reason: error.message }));

  // Every wait ends early when the run is stopped.
  type At = { method: string; url: string };

  function rest(d: Deps, at: At, ms: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const stop = () => reject(new Fail.Error("stopped", at));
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
    const at = { method: method(request), url: request.url };
    const gate = Limit.gate(
      d.gates,
      Limit.bucket(at.url, request.headers?.authorization, request.bucket),
      d.pace,
    );
    const state = { n: 0 };
    while (true) {
      await rest(d, at, Limit.reserve(gate, d.clock.now()));
      const got = await once(d, gate, request);
      if (got.kind === "ok") return got.value;
      if (got.kind === "bad")
        throw new Fail.Error("bad-response", { ...at, reason: got.reason });
      if (got.kind === "fatal")
        throw new Fail.Error("http", { ...at, reason: got.reason });
      if (got.kind === "wait") {
        await rest(d, at, got.ms);
        continue;
      }
      if (d.signal.aborted) throw new Fail.Error("stopped", at);
      state.n += 1;
      if (state.n >= d.options.tries)
        throw new Fail.Error("http", { ...at, reason: got.reason });
      await rest(d, at, d.options.delay * 2 ** (state.n - 1));
    }
  }

  export const client = (d: Deps): Client => ({
    json: (request) => json(d, request),
    read: async (request, schema) =>
      shaped(schema, await json(d, request), request),
  });
}
