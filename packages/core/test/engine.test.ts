import { expect } from "bun:test";
import { Engine } from "../src/engine";
import { Fail } from "../src/fail";
import { Limit } from "../src/limit";
import { Mark } from "../src/mark";
import { Raw } from "../src/raw";
import type { Source } from "../src/source";
import { Store } from "../src/store";
import { Task } from "../src/task";
import { Testing } from "./testing";

const { epoch, message } = Testing;

type Step = {
  ids: number[];
  cursor: string | null;
  bad?: number[];
  marks?: Mark.Mark[];
};

type Script = { tail: Step[]; bucket?: string; throttled?: number };

function source(script: Script, calls: string[]): Source.Source {
  const tail: Source.Fetch = async function* (_, cursor) {
    calls.push(cursor ?? "-");
    const from = script.tail.findIndex((step) => step.cursor === cursor) + 1;
    for (const step of script.tail.slice(cursor === null ? 0 : from))
      yield {
        entries: step.ids.map((id) => ({
          kind: "A",
          id,
          body: step.bad?.includes(id) ?? false,
        })),
        cursor: step.cursor,
        marks: step.marks ?? [],
      };
    if (script.throttled !== undefined)
      throw new Fail.Error("throttled", { url: "U", until: script.throttled });
  };
  return {
    limit: { ...Testing.open, bucket: script.bucket ?? "A" },
    tail,
    normalize: (_, entries) => ({
      rows: Testing.rows({
        messages: entries
          .filter((entry) => entry.body === false)
          .map((entry) => message({ id: entry.id })),
      }),
      bad: entries
        .filter((entry) => entry.body === true)
        .map((entry) => ({ kind: entry.kind, id: entry.id, reason: "R" })),
    }),
  };
}

type Run = {
  name: string;
  rows?: Partial<Store.Rows>;
  task?: Partial<Task.State>;
  holds?: [string, number][];
  script: Script;
  budget?: number;
  runs?: number;
  expect: {
    summary?: {
      end?: Engine.End["end"];
      pages?: number;
      entries?: number;
      bad?: number;
      until?: number;
    };
    calls?: string[];
    messages?: number[];
    gone?: number[];
    task?: Partial<Task.State>;
    held?: number | null;
    bad?: number[];
    marks?: [number, number][];
  };
};

const page = (cursor: string, ...ids: number[]): Step => ({ ids, cursor });

const runs: Run[] = [
  {
    name: "each page is written with its cursor",
    script: { tail: [page("A", 1), page("B", 2)] },
    expect: {
      summary: { end: "done", pages: 2, entries: 2, bad: 0 },
      calls: ["-"],
      messages: [1, 2],
      task: { cursor: "B", done: epoch },
    },
  },
  {
    name: "the budget stops between pages",
    script: { tail: [page("A", 1), page("B", 2)] },
    budget: 1,
    expect: {
      summary: { end: "budget", pages: 1 },
      messages: [1],
      task: { cursor: "A", done: null },
    },
  },
  {
    name: "a run resumes from the saved cursor",
    task: { cursor: "A" },
    script: { tail: [page("A", 1), page("B", 2)] },
    expect: { calls: ["A"], messages: [2] },
  },
  {
    name: "runs resume one after another until the source is caught up",
    script: { tail: [page("A", 1), page("B", 3)] },
    budget: 1,
    runs: 3,
    expect: {
      summary: { end: "done" },
      calls: ["-", "A", "B"],
      messages: [1, 3],
      task: { cursor: "B", done: epoch },
    },
  },
  {
    name: "a finished run leaves what it did not fetch as it was",
    rows: { messages: [message({ id: 1 }), message({ id: 2 })] },
    script: { tail: [page("A", 1)] },
    expect: { summary: { end: "done" }, messages: [1, 2], gone: [] },
  },
  {
    name: "a page's marks are saved with it",
    script: {
      tail: [{ ids: [1], cursor: "A", marks: [{ id: 5, value: 9 }] }],
    },
    expect: { marks: [[5, 9]] },
  },
  {
    name: "a throttled fetch holds its bucket",
    script: { tail: [page("A", 1)], throttled: epoch + 5 },
    expect: {
      summary: { end: "waiting", until: epoch + 5, pages: 1 },
      messages: [1],
      task: { cursor: "A", done: null },
      held: epoch + 5,
    },
  },
  {
    name: "a held bucket fetches nothing",
    holds: [["A", epoch + 5]],
    script: { tail: [page("A", 1)] },
    expect: {
      summary: { end: "waiting", until: epoch + 5, pages: 0 },
      calls: [],
      messages: [],
    },
  },
  {
    name: "a throttled source stays held on the next run",
    script: { tail: [page("A", 1)], throttled: epoch + 5 },
    runs: 2,
    expect: {
      summary: { end: "waiting", until: epoch + 5, pages: 0 },
      calls: ["-"],
    },
  },
  {
    name: "a hold that has passed is over",
    holds: [["A", epoch]],
    script: { tail: [page("A", 1)] },
    expect: { summary: { end: "done" }, calls: ["-"], held: null },
  },
  {
    name: "another bucket's hold does not stop the source",
    holds: [["B", epoch + 5]],
    script: { tail: [page("A", 1)] },
    expect: { summary: { end: "done" }, calls: ["-"] },
  },
  {
    name: "a source sharing a held bucket fetches nothing",
    holds: [["B", epoch + 5]],
    script: { tail: [page("A", 1)], bucket: "B" },
    expect: { summary: { end: "waiting", until: epoch + 5 }, calls: [] },
  },
  {
    name: "an unreadable entry is kept raw and the cursor moves on",
    script: { tail: [{ ids: [1, 2], cursor: "A", bad: [2] }] },
    expect: {
      summary: { entries: 2, bad: 1 },
      messages: [1],
      bad: [2],
      task: { cursor: "A" },
    },
  },
];

Testing.each("Engine.run", runs, async (it) => {
  const at = Testing.scope(it.rows);
  Task.set(at, it.task ?? {});
  for (const [bucket, until] of it.holds ?? [])
    Limit.hold(at.db, bucket, until);
  const calls: string[] = [];
  const d = {
    at,
    source: source(it.script, calls),
    http: Testing.http,
    clock: Testing.clock(),
  };
  const summaries: Engine.Summary[] = [];
  for (const _ of Array.from({ length: it.runs ?? 1 }))
    summaries.push(await Engine.run(d, { budget: it.budget ?? 10 }));
  const e = it.expect;
  const messages = Testing.dump(at).messages;
  if (e.summary !== undefined)
    expect(summaries.at(-1)).toMatchObject(e.summary);
  if (e.calls !== undefined) expect(calls).toEqual(e.calls);
  if (e.messages !== undefined)
    expect(messages.map((m) => m.id)).toEqual(e.messages);
  if (e.gone !== undefined)
    expect(messages.filter((m) => m.gone === 1).map((m) => m.id)).toEqual(
      e.gone,
    );
  if (e.task !== undefined) expect(Task.get(at)).toMatchObject(e.task);
  if (e.held !== undefined)
    expect(Limit.until(at.db, d.source.limit.bucket, epoch)).toBe(e.held);
  if (e.bad !== undefined)
    expect(Raw.bad(at).map((bad) => bad.id)).toEqual(e.bad);
  if (e.marks !== undefined) expect([...Mark.get(at)]).toEqual(e.marks);
});

type Rebuild = {
  name: string;
  script: Script;
  stray?: Partial<Store.Rows>;
  other?: Partial<Store.Rows>;
  expect: { messages: number[]; rebuilt: Engine.Rebuilt; other?: number[] };
};

const rebuilds: Rebuild[] = [
  {
    name: "rows come back from raw and nothing else survives",
    script: { tail: [page("A", 1, 2)] },
    stray: { messages: [message({ id: 9 })] },
    expect: { messages: [1, 2], rebuilt: { entries: 2, bad: 0 } },
  },
  {
    name: "unreadable entries stay out and are counted",
    script: { tail: [{ ids: [1, 2], cursor: "A", bad: [2] }] },
    expect: { messages: [1], rebuilt: { entries: 2, bad: 1 } },
  },
  {
    name: "another source keeps its rows",
    script: { tail: [page("A", 1)] },
    other: { messages: [message({ id: 7 })] },
    expect: { messages: [1], rebuilt: { entries: 1, bad: 0 }, other: [7] },
  },
];

Testing.each("Engine.rebuild", rebuilds, async (it) => {
  const at = Testing.scope();
  const other = Testing.scope(it.other, "b", at.db);
  const d = {
    at,
    source: source(it.script, []),
    http: Testing.http,
    clock: Testing.clock(),
  };
  await Engine.run(d, Engine.defaults);
  Store.write(at, Testing.rows(it.stray));
  const rebuilt = Engine.rebuild(d);
  expect({
    messages: Testing.ids(at, "messages"),
    rebuilt,
    other: Testing.ids(other, "messages"),
  }).toEqual({ other: [], ...it.expect });
});

type Status = {
  name: string;
  rows: Partial<Store.Rows>;
  task: Partial<Task.State>;
  bad: Raw.Bad[];
  expect: Engine.Status;
};

const statuses: Status[] = [
  {
    name: "counts and task state",
    rows: {
      threads: [Testing.thread({ id: 1 })],
      messages: [message({ id: 1 }), message({ id: 2 })],
    },
    task: { done: epoch },
    bad: [{ kind: "A", id: 1, reason: "R" }],
    expect: {
      threads: 1,
      messages: 2,
      bad: 1,
      task: { cursor: null, done: epoch },
    },
  },
];

Testing.each("Engine.status", statuses, (it) => {
  const at = Testing.scope(it.rows);
  Testing.scope(it.rows, "b", at.db);
  Task.set(at, it.task);
  Raw.put(
    at,
    it.bad.map((bad) => ({ kind: bad.kind, id: bad.id, body: null })),
    it.bad,
  );
  expect(Engine.status(at)).toEqual(it.expect);
});
