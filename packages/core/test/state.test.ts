import { expect } from "bun:test";
import { z } from "zod";
import { Provider } from "../src/provider";
import { State } from "../src/state";
import { Testing } from "./testing";

type Test = {
  name: string;
  sets: [string, string][];
  get: string;
  expect: string | null;
};

const cursor = JSON.stringify({ a: { since: null, page: 2 }, b: ["x", 1] });

const tests: Test[] = [
  { name: "a key never set is null", sets: [], get: "a", expect: null },
  { name: "a set value comes back", sets: [["a", "1"]], get: "a", expect: "1" },
  {
    name: "a later set replaces the value",
    sets: [
      ["a", "1"],
      ["a", "2"],
    ],
    get: "a",
    expect: "2",
  },
  {
    name: "keys are apart",
    sets: [
      ["a", "1"],
      ["b", "2"],
    ],
    get: "a",
    expect: "1",
  },
  {
    name: "another key's value is not this one's",
    sets: [["b", "2"]],
    get: "a",
    expect: null,
  },
  { name: "an empty value is kept", sets: [["a", ""]], get: "a", expect: "" },
  {
    name: "a json value comes back as written",
    sets: [["cursor", cursor]],
    get: "cursor",
    expect: cursor,
  },
];

Testing.each("State", tests, (it) => {
  const db = Provider.open(":memory:");
  for (const [key, value] of it.sets) State.set(db, key, value);
  expect(State.get(db, it.get)).toBe(it.expect);
});

type Shaped = {
  name: string;
  write?: unknown;
  set?: string;
  schema: z.ZodType;
  expect: { value?: unknown; kept?: string | null; error?: boolean };
};

const Mark = z.object({ since: z.string().nullable(), page: z.number() });

const shaped: Shaped[] = [
  {
    name: "a key never written reads as null",
    schema: Mark,
    expect: { value: null, kept: null },
  },
  {
    name: "a value written comes back in its shape, kept as json",
    write: { since: null, page: 2 },
    schema: Mark,
    expect: {
      value: { since: null, page: 2 },
      kept: '{"since":null,"page":2}',
    },
  },
  {
    name: "a null written reads as null",
    write: null,
    schema: z.string().nullable(),
    expect: { value: null, kept: "null" },
  },
  {
    name: "a value in another shape is refused",
    write: { since: 1, page: "2" },
    schema: Mark,
    expect: { error: true },
  },
  {
    name: "a value that is not json is refused",
    set: "{",
    schema: Mark,
    expect: { error: true },
  },
];

Testing.each("State.read", shaped, async (it) => {
  const db = Provider.open(":memory:");
  if ("write" in it) State.write(db, "a", it.write);
  if (it.set !== undefined) State.set(db, "a", it.set);
  const { value, error } = await Testing.outcome(
    () => State.read(db, "a", it.schema),
    Error,
  );
  expect(error !== undefined).toBe(it.expect.error ?? false);
  if (error !== undefined) return;
  expect(value).toEqual(it.expect.value);
  expect(State.get(db, "a")).toBe(it.expect.kept ?? null);
});
