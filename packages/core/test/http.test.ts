import { expect } from "bun:test";
import { Fail } from "../src/fail";
import { Http } from "../src/http";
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
    name: "a body that is not json",
    replies: [{ text: "A" }],
    expect: { error: "bad-response", hits: ["-"] },
  },
];

function serve(replies: Reply[]): Testing.Fake {
  const hits: string[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const reply = replies[Math.min(hits.length, replies.length - 1)]!;
      hits.push(req.headers.get("authorization") ?? "-");
      if (reply.hang === true) await Bun.sleep(300);
      return new Response(reply.text ?? JSON.stringify(reply.json ?? null), {
        status: reply.status ?? 200,
        headers: reply.headers,
      });
    },
  });
  return { url: server.url.origin, hits, stop: () => server.stop(true) };
}

Testing.each("Http.json", jsons, async (it) => {
  const fake = serve(it.replies);
  const { value, error } = await Testing.outcome(
    () =>
      Http.json(Testing.clock(), Testing.http, {
        url: fake.url,
        headers: it.headers,
      }),
    Fail.Error,
  ).finally(fake.stop);
  expect(error?.kind).toBe(it.expect.error);
  expect(value).toEqual(it.expect.value);
  expect(fake.hits).toEqual(it.expect.hits);
  if (it.expect.until !== undefined)
    expect(error?.data).toMatchObject({ until: it.expect.until });
});
