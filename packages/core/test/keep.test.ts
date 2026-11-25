import { expect } from "bun:test";
import { z } from "zod";
import { Keep } from "../src/keep";
import { Provider } from "../src/provider";
import type { Store } from "../src/store";
import { Testing } from "./testing";

type Step = ["put" | "mark", Keep.Entry[], Keep.Bad[]?];

type Test = {
  name: string;
  steps: Step[];
  size?: number;
  expect: { pages: Keep.Entry[][]; bad?: Keep.Bad[] };
};

const entry = (kind: string, id: Store.Id, body: unknown = id): Keep.Entry => ({
  kind,
  id,
  body,
});

const bad = (kind: string, id: Store.Id, reason = "R"): Keep.Bad => ({
  kind,
  id,
  reason,
});

const nested = {
  a: [1, "B", null, { c: true, d: [] }],
  e: 1.5,
  f: 'é ✓ "q" \n',
  g: {},
};

const tests: Test[] = [
  { name: "nothing kept is no pages", steps: [], expect: { pages: [] } },
  {
    name: "nested json comes back as written",
    steps: [["put", [entry("A", 1, nested), entry("A", "s", [nested])]]],
    expect: { pages: [[entry("A", 1, nested), entry("A", "s", [nested])]] },
  },
  {
    name: "a later put replaces the body",
    steps: [
      ["put", [entry("A", 1, 1)]],
      ["put", [entry("A", 1, { b: 2 })]],
    ],
    expect: { pages: [[entry("A", 1, { b: 2 })]] },
  },
  {
    name: "pages are ordered by kind then id and cut to size",
    steps: [
      ["put", [entry("B", 1), entry("A", 2), entry("A", 1), entry("B", 2)]],
      ["put", [entry("A", 3)]],
    ],
    size: 2,
    expect: {
      pages: [
        [entry("A", 1), entry("A", 2)],
        [entry("A", 3), entry("B", 1)],
        [entry("B", 2)],
      ],
    },
  },
  {
    name: "a last page that is full ends the pages",
    steps: [["put", [entry("A", 1), entry("A", 2)]]],
    size: 2,
    expect: { pages: [[entry("A", 1), entry("A", 2)]] },
  },
  {
    name: "integer and string ids mix in one order across pages",
    steps: [
      [
        "put",
        [
          entry("B", "x"),
          entry("A", 2),
          entry("A", "1"),
          entry("A", 10),
          entry("A", "b"),
          entry("B", 3),
          entry("A", 1),
          entry("A", "10"),
        ],
      ],
    ],
    size: 3,
    expect: {
      pages: [
        [entry("A", 1), entry("A", 2), entry("A", 10)],
        [entry("A", "1"), entry("A", "10"), entry("A", "b")],
        [entry("B", 3), entry("B", "x")],
      ],
    },
  },
  {
    name: "an integer id and its string are two entries",
    steps: [["put", [entry("A", "42", "S"), entry("A", 42, "N")]]],
    expect: { pages: [[entry("A", 42, "N"), entry("A", "42", "S")]] },
  },
  {
    name: "a bad entry keeps its body and its reason",
    steps: [["put", [entry("A", 1)], [bad("A", 1)]]],
    expect: { pages: [[entry("A", 1)]], bad: [bad("A", 1)] },
  },
  {
    name: "a reason goes only to the entry it names",
    steps: [
      ["put", [entry("A", 1), entry("A", "1"), entry("B", 1)], [bad("A", "1")]],
    ],
    expect: {
      pages: [[entry("A", 1), entry("A", "1"), entry("B", 1)]],
      bad: [bad("A", "1")],
    },
  },
  {
    name: "a reason for an entry not put is dropped",
    steps: [["put", [entry("A", 1)], [bad("A", 2)]]],
    expect: { pages: [[entry("A", 1)]] },
  },
  {
    name: "a later good put clears the reason",
    steps: [
      ["put", [entry("A", 1)], [bad("A", 1)]],
      ["put", [entry("A", 1, 2)]],
    ],
    expect: { pages: [[entry("A", 1, 2)]] },
  },
  {
    name: "a later bad put records its reason",
    steps: [
      ["put", [entry("A", 1)], [bad("A", 1)]],
      ["put", [entry("A", 1, 2)], [bad("A", 1, "S")]],
    ],
    expect: { pages: [[entry("A", 1, 2)]], bad: [bad("A", 1, "S")] },
  },
  {
    name: "bad entries are listed by kind then id",
    steps: [
      [
        "put",
        [entry("B", 1), entry("A", "x"), entry("A", 2)],
        [bad("B", 1), bad("A", "x"), bad("A", 2)],
      ],
    ],
    size: 5,
    expect: {
      pages: [[entry("A", 2), entry("A", "x"), entry("B", 1)]],
      bad: [bad("A", 2), bad("A", "x"), bad("B", 1)],
    },
  },
  {
    name: "a mark records a reason and leaves the body",
    steps: [
      ["put", [entry("A", 1, 1)]],
      ["mark", [entry("A", 1, 2)], [bad("A", 1)]],
    ],
    expect: { pages: [[entry("A", 1, 1)]], bad: [bad("A", 1)] },
  },
  {
    name: "a mark without a reason clears it and leaves the body",
    steps: [
      ["put", [entry("A", 1, 1)], [bad("A", 1)]],
      ["mark", [entry("A", 1, 2)]],
    ],
    expect: { pages: [[entry("A", 1, 1)]] },
  },
  {
    name: "a mark changes a reason",
    steps: [
      ["put", [entry("A", 1)], [bad("A", 1)]],
      ["mark", [entry("A", 1)], [bad("A", 1, "S")]],
    ],
    expect: { pages: [[entry("A", 1)]], bad: [bad("A", 1, "S")] },
  },
  {
    name: "a mark leaves the entries it is not given",
    steps: [
      ["put", [entry("A", 1), entry("A", 2)], [bad("A", 1), bad("A", 2)]],
      ["mark", [entry("A", 1)]],
    ],
    expect: { pages: [[entry("A", 1), entry("A", 2)]], bad: [bad("A", 2)] },
  },
  {
    name: "a mark of an entry not held adds nothing",
    steps: [["mark", [entry("A", 1)], [bad("A", 1)]]],
    expect: { pages: [] },
  },
];

Testing.each("Keep", tests, (it) => {
  const db = Provider.open(":memory:");
  for (const [op, entries, reasons] of it.steps)
    Keep[op](db, entries, reasons ?? []);
  expect([...Keep.pages(db, it.size ?? 10)]).toEqual(it.expect.pages);
  expect(Keep.bad(db)).toEqual(it.expect.bad ?? []);
});

const N = z.object({ n: z.number() });

// A reads as a thread, B is left out, and nothing reads a C.
const readers: Record<string, Keep.Reader> = {
  A: Keep.reader(N, (v) => ({ threads: [Testing.thread({ id: v.n })] })),
  B: Keep.reader(N, () => null),
};

const a = (n: number) => entry("A", n, { n });

const ids = (batch: Store.Batch) => (batch.threads ?? []).map((t) => t.id);

type Saved = {
  name: string;
  held?: [Keep.Entry[], Keep.Bad[]?];
  entries: Keep.Entry[];
  also?: "moves" | "throws";
  expect: {
    emitted: Store.Id[][];
    pages: Keep.Entry[][];
    bad?: Keep.Bad[];
    moved?: boolean;
    error?: boolean;
  };
};

const unread = [
  bad("A", 2, "✖ Invalid input: expected number, received string\n  → at n"),
  bad("C", 1, "unknown kind"),
];

const saves: Saved[] = [
  {
    name: "what reads is emitted and kept, and what does not is kept with its reason",
    entries: [
      a(1),
      entry("A", 2, { n: "x" }),
      entry("B", 1, { n: 1 }),
      entry("C", 1),
    ],
    expect: {
      emitted: [[1]],
      pages: [[a(1), entry("A", 2, { n: "x" }), entry("C", 1)]],
      bad: unread,
    },
  },
  {
    name: "a payload kept before is replaced, and its reason with it",
    held: [[entry("A", 1, { n: "x" })], [bad("A", 1)]],
    entries: [a(1)],
    expect: { emitted: [[1]], pages: [[a(1)]] },
  },
  {
    name: "what else there is to do is done with the keeping",
    entries: [a(1)],
    also: "moves",
    expect: { emitted: [[1]], pages: [[a(1)]], moved: true },
  },
  {
    name: "if that fails nothing is kept, though the emit stands",
    entries: [a(1)],
    also: "throws",
    expect: { emitted: [[1]], pages: [], error: true },
  },
];

class Halt extends Error {}

Testing.each("Keep.save", saves, async (it) => {
  const db = Provider.open(":memory:");
  if (it.held !== undefined) Keep.put(db, it.held[0], it.held[1] ?? []);
  const emitted: Store.Id[][] = [];
  const state = { moved: false };
  const also = {
    moves: () => {
      state.moved = true;
    },
    throws: () => {
      throw new Halt();
    },
  };
  const { error } = await Testing.outcome(
    () =>
      Keep.save(
        { db, emit: (batch) => emitted.push(ids(batch)) },
        readers,
        it.entries,
        it.also === undefined ? undefined : also[it.also],
      ),
    Halt,
  );
  expect(error !== undefined).toBe(it.expect.error ?? false);
  expect(emitted).toEqual(it.expect.emitted);
  expect([...Keep.pages(db, 10)]).toEqual(it.expect.pages);
  expect(Keep.bad(db)).toEqual(it.expect.bad ?? []);
  expect(state.moved).toBe(it.expect.moved ?? false);
});

type Replayed = {
  name: string;
  held: [Keep.Entry[], Keep.Bad[]?];
  size: number;
  expect: { emitted: Store.Id[][]; bad?: Keep.Bad[] };
};

const replays: Replayed[] = [
  {
    name: "nothing kept emits nothing",
    held: [[]],
    size: 2,
    expect: { emitted: [] },
  },
  {
    name: "everything kept is emitted again, a page at a time",
    held: [[a(1), a(2), a(3)]],
    size: 2,
    expect: { emitted: [[1, 2], [3]] },
  },
  {
    name: "reasons are brought up to how each payload reads now",
    held: [
      [a(1), entry("A", 2, { n: "x" }), entry("C", 1)],
      [bad("A", 1, "stale")],
    ],
    size: 10,
    expect: { emitted: [[1]], bad: unread },
  },
];

Testing.each("Keep.replay", replays, (it) => {
  const db = Provider.open(":memory:");
  Keep.put(db, it.held[0], it.held[1] ?? []);
  const emitted: Store.Id[][] = [];
  Keep.replay(
    { db, emit: (batch) => emitted.push(ids(batch)) },
    readers,
    it.size,
  );
  expect(emitted).toEqual(it.expect.emitted);
  expect(Keep.bad(db)).toEqual(it.expect.bad ?? []);
});
