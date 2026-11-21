import { expect } from "bun:test";
import { Limit } from "../src/limit";
import { Testing } from "./testing";

const { epoch, open } = Testing;

type Bucket = {
  name: string;
  url: string;
  secret?: string;
  quota?: string;
  expect: string;
};

const buckets: Bucket[] = [
  { name: "the host names an open bucket", url: "http://h/a?b", expect: "h" },
  { name: "a port is part of the host", url: "http://h:8/a", expect: "h:8" },
  {
    name: "a secret gets its own bucket",
    url: "http://h/a",
    secret: "S",
    expect: "h S",
  },
  {
    name: "the path and query are not part of it",
    url: "https://h/a/b?c=d",
    secret: "S",
    expect: "h S",
  },
  {
    name: "a named quota gets its own bucket",
    url: "http://h/a",
    secret: "S",
    quota: "q",
    expect: "h/q S",
  },
  {
    name: "a named quota without a secret",
    url: "http://h/a",
    quota: "q",
    expect: "h/q",
  },
];

Testing.each("Limit.bucket", buckets, (it) => {
  expect(Limit.bucket(it.url, it.secret, it.quota)).toBe(it.expect);
});

type Gate = {
  name: string;
  buckets: [string, string];
  apart?: boolean;
  expect: { same: boolean; gap: number };
};

const gates: Gate[] = [
  {
    name: "one bucket has one gate that keeps its first pace",
    buckets: ["h", "h"],
    expect: { same: true, gap: 1 },
  },
  {
    name: "two buckets have two gates",
    buckets: ["h", "h S"],
    expect: { same: false, gap: 2 },
  },
  {
    name: "one bucket in two sets of gates has two gates",
    buckets: ["h", "h"],
    apart: true,
    expect: { same: false, gap: 2 },
  },
];

Testing.each("Limit.gate", gates, (it) => {
  const held = Limit.gates();
  const first = Limit.gate(held, it.buckets[0], { gap: 1, keep: 0 });
  const second = Limit.gate(
    it.apart === true ? Limit.gates() : held,
    it.buckets[1],
    { gap: 2, keep: 0 },
  );
  expect({ same: first === second, gap: second.pace.gap }).toEqual(it.expect);
  expect(first).toMatchObject({ last: null, until: null });
});

type Spent = {
  name: string;
  keep: number;
  remaining: number;
  expect: boolean;
};

const spents: Spent[] = [
  { name: "above the reserve", keep: 0.2, remaining: 3, expect: false },
  { name: "at the reserve", keep: 0.2, remaining: 2, expect: true },
  { name: "below the reserve", keep: 0.2, remaining: 1, expect: true },
  { name: "no reserve and some left", keep: 0, remaining: 1, expect: false },
  { name: "no reserve and none left", keep: 0, remaining: 0, expect: true },
];

Testing.each("Limit.spent", spents, (it) => {
  const quota = { limit: 10, remaining: it.remaining, reset: epoch };
  expect(Limit.spent({ ...open, keep: it.keep }, quota)).toBe(it.expect);
});

type Reserve = {
  name: string;
  gap?: number;
  last?: number;
  until?: number;
  expect: { wait: number; last: number };
};

const reserves: Reserve[] = [
  {
    name: "a fresh gate does not wait",
    gap: 1000,
    expect: { wait: 0, last: 0 },
  },
  {
    name: "the gap runs from the last send",
    gap: 1000,
    last: -400,
    expect: { wait: 600, last: 600 },
  },
  {
    name: "a gap already over does not wait",
    gap: 1000,
    last: -2000,
    expect: { wait: 0, last: 0 },
  },
  {
    name: "a send already claimed ahead pushes the next one after it",
    gap: 1000,
    last: 3000,
    expect: { wait: 4000, last: 4000 },
  },
  {
    name: "a hold waits until it ends",
    until: 5000,
    expect: { wait: 5000, last: 5000 },
  },
  {
    name: "a hold already over does not wait",
    until: -1,
    expect: { wait: 0, last: 0 },
  },
  {
    name: "the longer of the gap and the hold wins",
    gap: 1000,
    last: 0,
    until: 5000,
    expect: { wait: 5000, last: 5000 },
  },
];

const from = (ms: number | undefined) => (ms === undefined ? null : epoch + ms);

Testing.each("Limit.reserve", reserves, (it) => {
  const gate: Limit.Gate = {
    pace: { ...open, gap: it.gap ?? 0 },
    last: from(it.last),
    until: from(it.until),
  };
  const wait = Limit.reserve(gate, epoch);
  expect({ wait, last: gate.last! - epoch }).toEqual(it.expect);
});

type Queue = {
  name: string;
  n: number;
  gap: number;
  until?: number;
  expect: number[];
};

const queues: Queue[] = [
  {
    name: "sends claimed at once are spaced by the gap",
    n: 4,
    gap: 1000,
    expect: [0, 1000, 2000, 3000],
  },
  {
    name: "a quota hold pushes every send past it",
    n: 3,
    gap: 1000,
    until: 5000,
    expect: [5000, 6000, 7000],
  },
  { name: "no gap sends together", n: 3, gap: 0, expect: [0, 0, 0] },
];

Testing.each("Limit.reserve at once", queues, (it) => {
  const gate = Limit.gate(Limit.gates(), "h", { ...open, gap: it.gap });
  gate.until = from(it.until);
  expect(
    Array.from({ length: it.n }, () => Limit.reserve(gate, epoch)),
  ).toEqual(it.expect);
});

type Seen = {
  name: string;
  before?: number;
  remaining: number;
  expect: number | null;
};

const seens: Seen[] = [
  { name: "a spent quota holds until its reset", remaining: 2, expect: 60 },
  { name: "a quota with room holds nothing", remaining: 3, expect: null },
  {
    name: "a quota with room lifts an earlier hold",
    before: 60,
    remaining: 3,
    expect: null,
  },
  {
    name: "a later spent quota moves the hold to its reset",
    before: 30,
    remaining: 0,
    expect: 60,
  },
];

Testing.each("Limit.seen", seens, (it) => {
  const gate: Limit.Gate = {
    pace: { ...open, keep: 0.2 },
    last: null,
    until: from(it.before),
  };
  Limit.seen(gate, { limit: 10, remaining: it.remaining, reset: epoch + 60 });
  expect(gate.until).toBe(from(it.expect ?? undefined));
});
