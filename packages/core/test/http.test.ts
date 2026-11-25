import { expect } from "bun:test";
import { z } from "zod";
import type { Clock } from "../src/clock";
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
    name: "a success with a spent quota is not throttled",
    status: 200,
    headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset(60) },
    expect: null,
  },
  {
    name: "retry-after is in seconds",
    status: 429,
    headers: { "retry-after": "2" },
    expect: 2000,
  },
  {
    name: "a forbidden retry-after is a throttle",
    status: 403,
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
    name: "a refusal whose reset already passed waits a minute",
    status: 403,
    headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset(-60) },
    expect: 60_000,
  },
  {
    name: "forbidden with quota left is not throttled",
    status: 403,
    headers: { "x-ratelimit-remaining": "5" },
    expect: null,
  },
  { name: "a bare forbidden is not throttled", status: 403, expect: null },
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
  halt?: boolean;
};

type Served = Testing.Fake & { times: number[] };

function serve(
  replies: Reply[],
  clock: Clock.Source,
  halt = new AbortController(),
): Served {
  const hits: string[] = [];
  const times: number[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const reply = replies[Math.min(hits.length, replies.length - 1)]!;
      hits.push(req.headers.get("authorization") ?? "-");
      times.push(clock.now() - epoch);
      if (reply.halt === true) halt.abort();
      if (reply.hang === true || reply.halt === true) await Bun.sleep(300);
      return new Response(reply.text ?? JSON.stringify(reply.json ?? null), {
        status: reply.status ?? 200,
        headers: reply.headers,
      });
    },
  });
  return { url: server.url.origin, hits, times, stop: () => server.stop(true) };
}

type Clocked = Clock.Source & { slept: number[] };

// The test clock, noting every wait it is asked for.
function clocked(): Clocked {
  const clock = Testing.clock();
  const slept: number[] = [];
  return {
    now: clock.now,
    sleep: (ms) => {
      slept.push(ms);
      return clock.sleep(ms);
    },
    slept,
  };
}

// A clock whose waits never end on their own, so only a stop can end them.
// The first wait stops the run when given the controller.
function stuck(halt?: AbortController): Clocked {
  const clock = Testing.clock();
  const slept: number[] = [];
  return {
    now: clock.now,
    sleep: (ms) => {
      slept.push(ms);
      halt?.abort();
      return new Promise(() => {});
    },
    slept,
  };
}

type Json = {
  name: string;
  replies: Reply[];
  headers?: Record<string, string>;
  prefix?: string;
  http?: Partial<Http.Options>;
  down?: boolean;
  expect: {
    value?: unknown;
    error?: Fail.Kind;
    hits: string[];
    times?: number[];
    slept?: number[];
  };
};

const ok = { json: 1 };

const jsons: Json[] = [
  {
    name: "a json body",
    replies: [{ json: { a: [1, "b"] } }],
    expect: { value: { a: [1, "b"] }, hits: ["-"] },
  },
  {
    name: "request headers are sent",
    replies: [ok],
    headers: { authorization: "A" },
    expect: { value: 1, hits: ["A"] },
  },
  {
    name: "a server error is retried",
    replies: [{ status: 500 }, ok],
    expect: { value: 1, hits: ["-", "-"] },
  },
  {
    name: "retries run out",
    replies: [{ status: 502 }],
    expect: { error: "http", hits: ["-", "-"] },
  },
  {
    name: "retries back off by doubling the delay",
    replies: [{ status: 500 }, { status: 503 }, { status: 500 }, ok],
    http: { tries: 4, delay: 100 },
    expect: {
      value: 1,
      hits: ["-", "-", "-", "-"],
      times: [0, 100, 300, 700],
      slept: [100, 200, 400],
    },
  },
  {
    name: "the last try is not followed by a wait",
    replies: [{ status: 500 }],
    http: { tries: 3, delay: 100 },
    expect: { error: "http", hits: ["-", "-", "-"], slept: [100, 200] },
  },
  {
    name: "a hung request times out and is retried",
    replies: [{ hang: true }, ok],
    expect: { value: 1, hits: ["-", "-"] },
  },
  {
    name: "a refused connection is retried until the tries run out",
    replies: [ok],
    down: true,
    http: { tries: 3, delay: 100 },
    expect: { error: "http", hits: [], slept: [100, 200] },
  },
  {
    name: "a client error is not retried",
    replies: [{ status: 404 }],
    expect: { error: "http", hits: ["-"] },
  },
  {
    name: "a forbidden reply with quota left is not retried",
    replies: [{ status: 403, headers: left(5, 60) }],
    expect: { error: "http", hits: ["-"] },
  },
  {
    name: "a body that is not json",
    replies: [{ text: "A" }],
    expect: { error: "bad-response", hits: ["-"] },
  },
  {
    name: "a prefix the request names is cut off before the json",
    replies: [{ text: ")]}'\n\n[1]" }],
    prefix: ")]}'",
    expect: { value: [1], hits: ["-"] },
  },
  {
    name: "a body missing the prefix the request names",
    replies: [{ json: [1] }],
    prefix: ")]}'",
    expect: { error: "bad-response", hits: ["-"] },
  },
  {
    name: "a throttle is waited out for its retry-after",
    replies: [{ status: 429, headers: { "retry-after": "2" } }, ok],
    expect: { value: 1, hits: ["-", "-"], times: [0, 2000] },
  },
  {
    name: "a long throttle is slept through",
    replies: [{ status: 429, headers: { "retry-after": "3600" } }, ok],
    expect: { value: 1, hits: ["-", "-"], times: [0, 3_600_000] },
  },
  {
    name: "a bare 429 waits a minute",
    replies: [{ status: 429 }, ok],
    expect: { value: 1, hits: ["-", "-"], times: [0, 60_000] },
  },
  {
    name: "a spent quota is waited out until its reset",
    replies: [{ status: 403, headers: left(0, 60) }, ok],
    expect: { value: 1, hits: ["-", "-"], times: [0, 60_000] },
  },
  {
    name: "throttles in a row use up no tries",
    replies: [
      { status: 429, headers: { "retry-after": "1" } },
      { status: 403, headers: left(0, 2) },
      { status: 429, headers: { "retry-after": "1" } },
      { status: 500 },
      ok,
    ],
    expect: {
      value: 1,
      hits: ["-", "-", "-", "-", "-"],
      times: [0, 1000, 2000, 3000, 3000],
    },
  },
  {
    name: "a throttle between errors neither uses nor restores a try",
    replies: [
      { status: 500 },
      { status: 429, headers: { "retry-after": "1" } },
      { status: 500 },
      ok,
    ],
    expect: { error: "http", hits: ["-", "-", "-"] },
  },
];

Testing.each("Http.json", jsons, async (it) => {
  const clock = clocked();
  const fake = serve(it.replies, clock);
  if (it.down === true) fake.stop();
  const json = Testing.client(Testing.open, {
    ...Testing.deps(),
    clock,
    http: { ...Testing.http, ...it.http },
  }).json;
  const { value, error } = await Testing.outcome(
    () => json({ url: fake.url, headers: it.headers, prefix: it.prefix }),
    Fail.Error,
  ).finally(fake.stop);
  expect(error?.kind).toBe(it.expect.error);
  expect(value).toEqual(it.expect.value);
  expect(fake.hits).toEqual(it.expect.hits);
  if (it.expect.times !== undefined)
    expect(fake.times).toEqual(it.expect.times);
  if (it.expect.slept !== undefined)
    expect(clock.slept).toEqual(it.expect.slept);
});

type Paced = {
  name: string;
  pace: Partial<Limit.Pace>;
  replies: Reply[];
  calls: number;
  expect: number[];
};

const paced: Paced[] = [
  {
    name: "the first request is not delayed",
    pace: { gap: 1000 },
    replies: [ok],
    calls: 1,
    expect: [0],
  },
  {
    name: "requests keep the gap between them",
    pace: { gap: 1000 },
    replies: [ok],
    calls: 3,
    expect: [0, 1000, 2000],
  },
  {
    name: "a retry keeps the gap too",
    pace: { gap: 1000 },
    replies: [{ status: 500 }, ok],
    calls: 1,
    expect: [0, 1000],
  },
  {
    name: "a throttled request keeps the gap after its wait",
    pace: { gap: 1000 },
    replies: [{ status: 429, headers: { "retry-after": "0" } }, ok],
    calls: 1,
    expect: [0, 1000],
  },
  {
    name: "a reply at the reserve holds the next request until the reset",
    pace: { keep: 0.2 },
    replies: [{ json: 1, headers: left(2, 30) }],
    calls: 2,
    expect: [0, 30_000],
  },
  {
    name: "a reply above the reserve holds nothing",
    pace: { keep: 0.2 },
    replies: [{ json: 1, headers: left(3, 30) }],
    calls: 2,
    expect: [0, 0],
  },
  {
    name: "a reply without a quota holds nothing",
    pace: { keep: 0.2 },
    replies: [ok],
    calls: 2,
    expect: [0, 0],
  },
  {
    name: "a hold of an hour is slept through",
    pace: { keep: 0.2 },
    replies: [{ json: 1, headers: left(2, 3600) }],
    calls: 2,
    expect: [0, 3_600_000],
  },
  {
    name: "a refusal is waited out once, not retried at once",
    pace: {},
    replies: [{ status: 403, headers: left(0, 30) }, ok],
    calls: 1,
    expect: [0, 30_000],
  },
];

Testing.each("Http.json pacing", paced, async (it) => {
  const clock = Testing.clock();
  const fake = serve(it.replies, clock);
  const json = Testing.client(
    { ...Testing.open, ...it.pace },
    { ...Testing.deps(), clock },
  ).json;
  await (async () => {
    for (const _ of Array.from({ length: it.calls }))
      await json({ url: fake.url });
  })().finally(fake.stop);
  expect(fake.times).toEqual(it.expect);
});

type Stop = {
  name: string;
  halt: "before" | "between" | "wait" | "send";
  replies: Reply[];
  pace?: Partial<Limit.Pace>;
  http?: Partial<Http.Options>;
  calls?: number;
  expect: { hits: number; slept: number[] };
};

const stops: Stop[] = [
  {
    name: "a stop before the first send sends nothing",
    halt: "before",
    replies: [ok],
    expect: { hits: 0, slept: [] },
  },
  {
    name: "a stop between requests holds back the next without waiting",
    halt: "between",
    pace: { gap: 1000 },
    replies: [ok],
    calls: 2,
    expect: { hits: 1, slept: [] },
  },
  {
    name: "a stop ends a throttle's wait",
    halt: "wait",
    replies: [{ status: 429, headers: { "retry-after": "60" } }],
    expect: { hits: 1, slept: [60_000] },
  },
  {
    name: "a stop ends the wait for a spent quota's reset",
    halt: "wait",
    replies: [{ status: 403, headers: left(0, 60) }],
    expect: { hits: 1, slept: [60_000] },
  },
  {
    name: "a stop ends a backoff",
    halt: "wait",
    replies: [{ status: 500 }],
    http: { delay: 100 },
    expect: { hits: 1, slept: [100] },
  },
  {
    name: "a stop ends the wait for the gap",
    halt: "wait",
    pace: { gap: 1000 },
    replies: [ok],
    calls: 2,
    expect: { hits: 1, slept: [1000] },
  },
  {
    name: "a stop ends a quota hold",
    halt: "wait",
    pace: { keep: 0.2 },
    replies: [{ json: 1, headers: left(2, 30) }],
    calls: 2,
    expect: { hits: 1, slept: [30_000] },
  },
  {
    name: "a request cut short by a stop is not a failed try",
    halt: "send",
    replies: [{ halt: true }],
    http: { tries: 1 },
    expect: { hits: 1, slept: [] },
  },
];

Testing.each("Http.json stopped", stops, async (it) => {
  const halt = new AbortController();
  const clock = stuck(it.halt === "wait" ? halt : undefined);
  const fake = serve(it.replies, clock, halt);
  const json = Testing.client(
    { ...Testing.open, ...it.pace },
    {
      ...Testing.deps(halt.signal),
      clock,
      http: { ...Testing.http, ...it.http },
    },
  ).json;
  if (it.halt === "before") halt.abort();
  const { error } = await Testing.outcome(async () => {
    for (const n of Array.from({ length: it.calls ?? 1 }, (_, n) => n)) {
      if (n > 0 && it.halt === "between") halt.abort();
      await json({ url: fake.url });
    }
  }, Fail.Error).finally(fake.stop);
  expect({
    error: error?.kind,
    hits: fake.hits.length,
    slept: clock.slept,
  }).toEqual({ error: "stopped", ...it.expect });
});

type Shared = {
  name: string;
  auth: [string | null, string | null];
  bucket?: [string | undefined, string | undefined];
  host?: boolean;
  apart?: boolean;
  pace: Partial<Limit.Pace>;
  replies: Reply[];
  expect: number[];
};

const gap = { gap: 1000 };

const shared: Shared[] = [
  {
    name: "one credential paces both clients",
    auth: ["A", "A"],
    pace: gap,
    replies: [ok],
    expect: [0, 1000],
  },
  {
    name: "no credential paces both clients",
    auth: [null, null],
    pace: gap,
    replies: [ok],
    expect: [0, 1000],
  },
  {
    name: "two credentials are paced apart",
    auth: ["A", "B"],
    pace: gap,
    replies: [ok],
    expect: [0, 0],
  },
  {
    name: "a credential and none are paced apart",
    auth: ["A", null],
    pace: gap,
    replies: [ok],
    expect: [0, 0],
  },
  {
    name: "another host is paced apart",
    auth: ["A", "A"],
    host: true,
    pace: gap,
    replies: [ok],
    expect: [0, 0],
  },
  {
    name: "clients over separate gates are paced apart",
    auth: ["A", "A"],
    apart: true,
    pace: gap,
    replies: [ok],
    expect: [0, 0],
  },
  {
    name: "a quota hold seen by one client holds the other",
    auth: ["A", "A"],
    pace: { keep: 0.2 },
    replies: [{ json: 1, headers: left(2, 30) }],
    expect: [0, 30_000],
  },
  {
    name: "a named bucket is paced apart",
    auth: ["A", "A"],
    bucket: [undefined, "q"],
    pace: gap,
    replies: [ok],
    expect: [0, 0],
  },
  {
    name: "one named bucket paces both clients",
    auth: ["A", "A"],
    bucket: ["q", "q"],
    pace: gap,
    replies: [ok],
    expect: [0, 1000],
  },
  {
    name: "a quota hold does not cross named buckets",
    auth: ["A", "A"],
    bucket: [undefined, "q"],
    pace: { keep: 0.2 },
    replies: [{ json: 1, headers: left(2, 30) }],
    expect: [0, 0],
  },
  {
    name: "a quota hold does not cross credentials",
    auth: ["A", "B"],
    pace: { keep: 0.2 },
    replies: [{ json: 1, headers: left(2, 30) }],
    expect: [0, 0],
  },
];

Testing.each("Http.json shared gates", shared, async (it) => {
  const clock = Testing.clock();
  const fake = serve(it.replies, clock);
  const d = { ...Testing.deps(), clock };
  const pace = { ...Testing.open, ...it.pace };
  const clients = [
    Testing.client(pace, d),
    Testing.client(
      pace,
      it.apart === true ? { ...d, gates: Limit.gates() } : d,
    ),
  ];
  const urls = [
    fake.url,
    it.host === true ? fake.url.replace("localhost", "127.0.0.1") : fake.url,
  ];
  await (async () => {
    for (const [n, client] of clients.entries()) {
      const auth = it.auth[n] ?? null;
      await client.json({
        url: urls[n]!,
        headers: auth === null ? {} : { authorization: auth },
        bucket: it.bucket?.[n],
      });
    }
  })().finally(fake.stop);
  expect(fake.times).toEqual(it.expect);
});

type Sent = {
  name: string;
  body?: string;
  expect: { method: string; body: string };
};

const sents: Sent[] = [
  { name: "no body is a GET", expect: { method: "GET", body: "" } },
  {
    name: "a body is POSTed",
    body: '{"a":1}',
    expect: { method: "POST", body: '{"a":1}' },
  },
];

Testing.each("Http.json method", sents, async (it) => {
  const got: { method: string; body: string }[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      got.push({ method: req.method, body: await req.text() });
      return Response.json(1);
    },
  });
  await Testing.client()
    .json({ url: server.url.origin, body: it.body })
    .finally(() => server.stop(true));
  expect(got).toEqual([it.expect]);
});

type Named = { name: string; body?: string; expect: string };

const nameds: Named[] = [
  { name: "a failed GET says GET", expect: "GET" },
  { name: "a failed POST says POST", body: "{}", expect: "POST" },
];

Testing.each("Http.json failure", nameds, async (it) => {
  const fake = serve([{ status: 404 }], Testing.clock());
  const { error } = await Testing.outcome(
    () => Testing.client().json({ url: fake.url, body: it.body }),
    Fail.Error,
  ).finally(fake.stop);
  expect(error?.message).toBe(`${it.expect} ${fake.url} failed: status 404`);
});

type Shape = {
  name: string;
  answer: unknown;
  body?: string;
  expect: { value?: { a: number }; reason?: string };
};

const Thing = z.object({ a: z.number() });

const shapes: Shape[] = [
  {
    name: "an answer in the shape asked for comes back as it",
    answer: { a: 1, b: 2 },
    expect: { value: { a: 1 } },
  },
  {
    name: "an answer in another shape is the request's bad response",
    answer: { a: "1" },
    expect: {
      reason:
        "GET U returned something unexpected: ✖ Invalid input: expected number, received string\n  → at a",
    },
  },
  {
    name: "a POST's bad response says POST",
    answer: null,
    body: "{}",
    expect: {
      reason:
        "POST U returned something unexpected: ✖ Invalid input: expected object, received null",
    },
  },
];

// Read asks the host and shaped checks what is in hand; both fail alike.
Testing.each("Http.read", shapes, async (it) => {
  const server = Bun.serve({ port: 0, fetch: () => Response.json(it.answer) });
  const request = { url: server.url.origin, body: it.body };
  const said = (error?: Fail.Error) => error?.message.replace(request.url, "U");
  const read = await Testing.outcome(
    () => Testing.client().read(request, Thing),
    Fail.Error,
  ).finally(() => server.stop(true));
  const shaped = await Testing.outcome(
    () => Http.shaped(Thing, it.answer, request),
    Fail.Error,
  );
  for (const got of [read, shaped]) {
    expect(got.error?.kind).toBe(
      it.expect.reason === undefined ? undefined : "bad-response",
    );
    expect(said(got.error)).toBe(it.expect.reason);
    expect(got.value).toEqual(it.expect.value);
  }
});
