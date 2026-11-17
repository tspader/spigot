import { expect } from "bun:test";
import { Id } from "../src/id";
import { Limit } from "../src/limit";
import { Store } from "../src/store";
import { Testing } from "./testing";

const { epoch, open } = Testing;

type Bucket = { name: string; url: string; secret?: string; expect: string };

const buckets: Bucket[] = [
  { name: "the host names an open bucket", url: "http://h/a?b", expect: "h" },
  { name: "a port is part of the host", url: "http://h:8/a", expect: "h:8" },
  {
    name: "a secret gets its own bucket without being spelled out",
    url: "http://h/a",
    secret: "S",
    expect: `h ${Id.hash("S")}`,
  },
];

Testing.each("Limit.bucket", buckets, (it) => {
  expect(Limit.bucket(it.url, it.secret)).toBe(it.expect);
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

type Pause = {
  name: string;
  gap?: number;
  last?: number;
  until?: number;
  expect: number;
};

const pauses: Pause[] = [
  { name: "a fresh gate does not pause", gap: 1000, expect: 0 },
  {
    name: "the gap runs from the last request",
    gap: 1000,
    last: -400,
    expect: 600,
  },
  {
    name: "a gap already over does not pause",
    gap: 1000,
    last: -2000,
    expect: 0,
  },
  { name: "a hold pauses until it ends", until: 5000, expect: 5000 },
  { name: "a hold already over does not pause", until: -1, expect: 0 },
  {
    name: "the longer of the gap and the hold wins",
    gap: 1000,
    last: 0,
    until: 5000,
    expect: 5000,
  },
];

const from = (ms: number | undefined) => (ms === undefined ? null : epoch + ms);

Testing.each("Limit.pause", pauses, (it) => {
  const gate: Limit.Gate = {
    rule: { ...open, gap: it.gap ?? 0 },
    last: from(it.last),
    until: from(it.until),
  };
  expect(Limit.pause(gate, epoch)).toBe(it.expect);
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
];

Testing.each("Limit.seen", seens, (it) => {
  const gate: Limit.Gate = {
    rule: { ...open, keep: 0.2 },
    last: null,
    until: from(it.before),
  };
  Limit.seen(gate, { limit: 10, remaining: it.remaining, reset: epoch + 60 });
  expect(gate.until).toBe(from(it.expect ?? undefined));
});

type Hold = {
  name: string;
  holds: [string, number][];
  expect: { until: number | null; held: [string, number][] };
};

const holds: Hold[] = [
  { name: "nothing is held", holds: [], expect: { until: null, held: [] } },
  {
    name: "a hold is reported until it passes",
    holds: [["A", 5]],
    expect: { until: 5, held: [["A", 5]] },
  },
  {
    name: "a hold that has passed is over",
    holds: [["A", 0]],
    expect: { until: null, held: [] },
  },
  {
    name: "a newer hold replaces the old one",
    holds: [
      ["A", 9],
      ["A", 5],
    ],
    expect: { until: 5, held: [["A", 5]] },
  },
  {
    name: "another bucket's hold stays out",
    holds: [["B", 5]],
    expect: { until: null, held: [["B", 5]] },
  },
];

Testing.each("Limit.hold", holds, (it) => {
  const db = Store.open(":memory:");
  for (const [bucket, ms] of it.holds) Limit.hold(db, bucket, epoch + ms);
  expect({
    until: Limit.until(db, "A", epoch),
    held: Limit.held(db, epoch).map((h) => [h.bucket, h.until]),
  }).toEqual({
    until: from(it.expect.until ?? undefined),
    held: it.expect.held.map(([bucket, ms]) => [bucket, epoch + ms]),
  });
});
