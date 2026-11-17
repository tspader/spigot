import { expect } from "bun:test";
import { Raw } from "../src/raw";
import { Testing } from "./testing";

type Put = { entries: Raw.Entry[]; bad?: Raw.Bad[] };

type Test = {
  name: string;
  puts: Put[];
  other?: Put[];
  size?: number;
  expect: { pages: Raw.Entry[][]; bad?: Raw.Bad[] };
};

const entry = (kind: string, id: number, body: unknown = id): Raw.Entry => ({
  kind,
  id,
  body,
});

const tests: Test[] = [
  {
    name: "entries come back as written",
    puts: [{ entries: [entry("A", 1, { x: [1, "B"] })] }],
    expect: { pages: [[entry("A", 1, { x: [1, "B"] })]] },
  },
  {
    name: "a later put replaces the body",
    puts: [{ entries: [entry("A", 1, 1)] }, { entries: [entry("A", 1, 2)] }],
    expect: { pages: [[entry("A", 1, 2)]] },
  },
  {
    name: "pages are ordered by kind then id and cut to size",
    puts: [{ entries: [entry("B", 1), entry("A", 2), entry("A", 1)] }],
    size: 2,
    expect: { pages: [[entry("A", 1), entry("A", 2)], [entry("B", 1)]] },
  },
  {
    name: "a bad entry keeps its body and its reason",
    puts: [
      {
        entries: [entry("A", 1)],
        bad: [{ kind: "A", id: 1, reason: "R" }],
      },
    ],
    expect: {
      pages: [[entry("A", 1)]],
      bad: [{ kind: "A", id: 1, reason: "R" }],
    },
  },
  {
    name: "a later good put clears the reason",
    puts: [
      { entries: [entry("A", 1)], bad: [{ kind: "A", id: 1, reason: "R" }] },
      { entries: [entry("A", 1)] },
    ],
    expect: { pages: [[entry("A", 1)]] },
  },
  {
    name: "another source's entries stay out",
    puts: [{ entries: [entry("A", 1, 1)] }],
    other: [
      {
        entries: [entry("A", 1, 2), entry("A", 2)],
        bad: [{ kind: "A", id: 2, reason: "R" }],
      },
    ],
    expect: { pages: [[entry("A", 1, 1)]] },
  },
];

Testing.each("Raw.put", tests, (it) => {
  const at = Testing.scope();
  const other = Testing.scope({}, "b", at.db);
  for (const put of it.puts) Raw.put(at, put.entries, put.bad ?? []);
  for (const put of it.other ?? []) Raw.put(other, put.entries, put.bad ?? []);
  expect([...Raw.pages(at, it.size ?? 10)]).toEqual(it.expect.pages);
  expect(Raw.bad(at)).toEqual(it.expect.bad ?? []);
});
