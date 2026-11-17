import { expect } from "bun:test";
import { Fail } from "../src/fail";
import { Http } from "../src/http";
import { Limit } from "../src/limit";
import { Testing } from "./testing";

const { epoch } = Testing;
const reset = (secs: number) => String(epoch / 1000 + secs);

type Wait = {
  name: string;
  status: number;
  headers?: Record<string, string>;
  expect: number | null;
};

const waits: Wait[] = [
  { name: "a success is not throttled", status: 200, expect: null },
  {
    name: "retry-after is in seconds",
    status: 429,
    headers: { "retry-after": "2" },
    expect: 2000,
  },
  {
    name: "a spent quota waits for its reset",
    status: 403,
    headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset(60) },
    expect: 60_000,
  },
  {
    name: "retry-after wins over the reset",
    status: 429,
    headers: {
      "retry-after": "1",
      "x-ratelimit-remaining": "0",
      "x-ratelimit-reset": reset(60),
    },
    expect: 1000,
  },
  {
    name: "a reset already passed waits nothing",
    status: 403,
    headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset(-60) },
    expect: 0,
  },
  {
    name: "forbidden with quota left is not throttled",
    status: 403,
    headers: { "x-ratelimit-remaining": "5" },
    expect: null,
  },
  { name: "a bare 429 waits a minute", status: 429, expect: 60_000 },
];

Testing.each("Http.wait", waits, (it) => {
  const reply = { status: it.status, headers: new Headers(it.headers) };
  expect(Http.wait(reply, epoch)).toBe(it.expect);
});

type Quota = {
  name: string;
  headers: Record<string, string>;
  expect: Limit.Quota | null;
};

const left = (remaining: number, secs: number) => ({
  "x-ratelimit-limit": "10",
  "x-ratelimit-remaining": String(remaining),
  "x-ratelimit-reset": reset(secs),
});

const quotas: Quota[] = [
  {
    name: "the reset is in seconds",
    headers: left(4, 60),
    expect: { limit: 10, remaining: 4, reset: epoch + 60_000 },
  },
  { name: "no quota headers", headers: {}, expect: null },
  {
    name: "a quota missing a header is no quota",
    headers: { "x-ratelimit-limit": "10", "x-ratelimit-remaining": "4" },
    expect: null,
  },
];

Testing.each("Http.quota", quotas, (it) => {
  const reply = { status: 200, headers: new Headers(it.headers) };
  expect(Http.quota(reply)).toEqual(it.expect);
});

type Reply = {
  status?: number;
  headers?: Record<string, string>;
  json?: unknown;
  text?: string;
  hang?: boolean;
};

type Json = {
  name: string;
  replies: Reply[];
  headers?: Record<string, string>;
  expect: {
    value?: unknown;
    error?: Fail.Kind;
    until?: number;
    hits: string[];
  };
};

const jsons: Json[] = [
  {
    name: "a json body",
    replies: [{ json: { a: 1 } }],
    expect: { value: { a: 1 }, hits: ["-"] },
  },
  {
    name: "request headers are sent",
    replies: [{ json: 1 }],
    headers: { authorization: "A" },
    expect: { value: 1, hits: ["A"] },
  },
  {
    name: "a server error is retried",
    replies: [{ status: 500 }, { json: 1 }],
    expect: { value: 1, hits: ["-", "-"] },
  },
  {
    name: "retries run out",
    replies: [{ status: 500 }],
    expect: { error: "http", hits: ["-", "-"] },
  },
  {
    name: "a hung request times out and is retried",
    replies: [{ hang: true }, { json: 1 }],
    expect: { value: 1, hits: ["-", "-"] },
  },
  {
    name: "a client error is not retried",
    replies: [{ status: 404 }],
    expect: { error: "http", hits: ["-"] },
  },
  {
    name: "a short throttle is waited out",
    replies: [{ status: 429, headers: { "retry-after": "0" } }, { json: 1 }],
    expect: { value: 1, hits: ["-", "-"] },
  },
  {
    name: "a long throttle is handed back",
    replies: [{ status: 429, headers: { "retry-after": "3600" } }],
    expect: { error: "throttled", until: epoch + 3_600_000, hits: ["-"] },
  },
  {
    name: "a throttle that outlasts the retries is handed back",
    replies: [{ status: 429, headers: { "retry-after": "0" } }],
    expect: { error: "throttled", until: epoch, hits: ["-", "-"] },
  },
  {
    name: "a body that is not json",
    replies: [{ text: "A" }],
    expect: { error: "bad-response", hits: ["-"] },
  },
];

type Served = Testing.Fake & { times: number[] };

function serve(replies: Reply[], clock = Testing.clock()): Served {
  const hits: string[] = [];
  const times: number[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const reply = replies[Math.min(hits.length, replies.length - 1)]!;
      hits.push(req.headers.get("authorization") ?? "-");
      times.push(clock.now() - epoch);
      if (reply.hang === true) await Bun.sleep(300);
      return new Response(reply.text ?? JSON.stringify(reply.json ?? null), {
        status: reply.status ?? 200,
        headers: reply.headers,
      });
    },
  });
  return { url: server.url.origin, hits, times, stop: () => server.stop(true) };
}

Testing.each("Http.json", jsons, async (it) => {
  const fake = serve(it.replies);
  const { value, error } = await Testing.outcome(
    () =>
      Http.json(
        {
          http: Testing.http,
          clock: Testing.clock(),
          gate: Limit.gate(Testing.open),
        },
        { url: fake.url, headers: it.headers },
      ),
    Fail.Error,
  ).finally(fake.stop);
  expect(error?.kind).toBe(it.expect.error);
  expect(value).toEqual(it.expect.value);
  expect(fake.hits).toEqual(it.expect.hits);
  if (it.expect.until !== undefined)
    expect(error?.data).toMatchObject({ until: it.expect.until });
});

type Paced = {
  name: string;
  rule: Partial<Limit.Rule>;
  replies: Reply[];
  calls: number;
  expect: { times: number[]; error?: Fail.Kind; until?: number };
};

const paced: Paced[] = [
  {
    name: "the first request is not delayed",
    rule: { gap: 1000 },
    replies: [{ json: 1 }],
    calls: 1,
    expect: { times: [0] },
  },
  {
    name: "requests keep the gap between them",
    rule: { gap: 1000 },
    replies: [{ json: 1 }],
    calls: 3,
    expect: { times: [0, 1000, 2000] },
  },
  {
    name: "a retry keeps the gap too",
    rule: { gap: 1000 },
    replies: [{ status: 500 }, { json: 1 }],
    calls: 1,
    expect: { times: [0, 1000] },
  },
  {
    name: "a reply at the reserve holds the next request until the reset",
    rule: { keep: 0.2 },
    replies: [{ json: 1, headers: left(2, 30) }],
    calls: 2,
    expect: { times: [0, 30_000] },
  },
  {
    name: "a reply above the reserve holds nothing",
    rule: { keep: 0.2 },
    replies: [{ json: 1, headers: left(3, 30) }],
    calls: 2,
    expect: { times: [0, 0] },
  },
  {
    name: "a reply without a quota holds nothing",
    rule: { keep: 0.2 },
    replies: [{ json: 1 }],
    calls: 2,
    expect: { times: [0, 0] },
  },
  {
    name: "a hold longer than patience is handed back with nothing sent",
    rule: { keep: 0.2 },
    replies: [{ json: 1, headers: left(2, 3600) }],
    calls: 2,
    expect: { times: [0], error: "throttled", until: epoch + 3_600_000 },
  },
  {
    name: "a refusal is waited out once, not retried at once",
    rule: {},
    replies: [{ status: 403, headers: left(0, 30) }, { json: 1 }],
    calls: 1,
    expect: { times: [0, 30_000] },
  },
];

Testing.each("Http.json pacing", paced, async (it) => {
  const clock = Testing.clock();
  const fake = serve(it.replies, clock);
  const ctx = {
    http: { ...Testing.http, patience: 60_000 },
    clock,
    gate: Limit.gate({ ...Testing.open, ...it.rule }),
  };
  const { error } = await Testing.outcome(async () => {
    for (const _ of Array.from({ length: it.calls }))
      await Http.json(ctx, { url: fake.url });
  }, Fail.Error).finally(fake.stop);
  expect(fake.times).toEqual(it.expect.times);
  expect(error?.kind).toBe(it.expect.error);
  if (it.expect.until !== undefined)
    expect(error?.data).toMatchObject({ until: it.expect.until });
});
