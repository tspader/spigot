import { expect } from "bun:test";
import { Clock } from "../src/clock";
import { Testing } from "./testing";

type Test = {
  name: string;
  ms: number;
  abort: "never" | "before" | "during";
  expect: { under: number; over: number };
};

const tests: Test[] = [
  {
    name: "sleeps its time",
    ms: 30,
    abort: "never",
    expect: { over: 25, under: 500 },
  },
  {
    name: "ends at once when stopped during it",
    ms: 60_000,
    abort: "during",
    expect: { over: 0, under: 500 },
  },
  {
    name: "ends when its signal was already stopped",
    ms: 60_000,
    abort: "before",
    expect: { over: 0, under: 500 },
  },
];

Testing.each("Clock.real sleep", tests, async (it) => {
  const clock = Clock.real();
  const stop = new AbortController();
  if (it.abort === "before") stop.abort();
  if (it.abort === "during") setTimeout(() => stop.abort(), 5);
  const start = clock.now();
  await clock.sleep(it.ms, stop.signal);
  const took = clock.now() - start;
  expect(took).toBeGreaterThanOrEqual(it.expect.over);
  expect(took).toBeLessThan(it.expect.under);
});
