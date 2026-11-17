import { expect } from "bun:test";
import { Engine } from "../src/engine";
import { Fail } from "../src/fail";
import { Mark } from "../src/mark";
import { Raw } from "../src/raw";
import type { Source } from "../src/source";
import { Store } from "../src/store";
import { Task } from "../src/task";
import { Testing } from "./testing";

const { epoch, message } = Testing;
const day = 86_400_000;

type Tasks = { [K in Task.Op]?: Partial<Task.State> };

const seed = (at: Store.Scope, tasks: Tasks = {}) => {
  for (const op of ["tail", "scan"] as const) Task.set(at, op, tasks[op] ?? {});
};

type Plan = {
  name: string;
  tasks?: Tasks;
  scans: boolean;
  expect: Engine.Plan;
};

const plans: Plan[] = [
  {
    name: "a source without a scan tails",
    scans: false,
    expect: { op: "tail", until: null },
  },
  {
    name: "a scan that never finished comes first",
    scans: true,
    expect: { op: "scan", until: null },
  },
  {
    name: "a scan in progress continues",
    scans: true,
    tasks: { scan: { cursor: "A", done: epoch - day } },
    expect: { op: "scan", until: null },
  },
  {
    name: "a recent scan leaves the tail",
    scans: true,
    tasks: { scan: { done: epoch - day } },
    expect: { op: "tail", until: null },
  },
  {
    name: "an old scan is due again",
    scans: true,
    tasks: { scan: { done: epoch - 8 * day } },
    expect: { op: "scan", until: null },
  },
  {
    name: "the due op's wait is reported",
    scans: false,
    tasks: { tail: { wait: epoch + 1 } },
    expect: { op: "tail", until: epoch + 1 },
  },
  {
    name: "a wait in the past is over",
    scans: false,
    tasks: { tail: { wait: epoch - 1 } },
    expect: { op: "tail", until: null },
  },
];

Testing.each("Engine.plan", plans, (it) => {
  const at = Testing.scope();
  seed(at, it.tasks);
  expect(Engine.plan(Task.get(at), it.scans, epoch, 7 * day)).toEqual(
    it.expect,
  );
});

type Step = {
  ids: number[];
  cursor: string | null;
  bad?: number[];
  marks?: Mark.Mark[];
};

type Script = { tail: Step[]; scan?: Step[]; throttled?: number };

function source(script: Script, calls: string[]): Source.Source {
  const fetch = (op: Task.Op, steps: Step[]): Source.Fetch =>
    async function* (_, cursor) {
      calls.push(`${op} ${cursor ?? "-"}`);
      const from = steps.findIndex((step) => step.cursor === cursor) + 1;
      for (const step of steps.slice(cursor === null ? 0 : from))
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
        throw new Fail.Error("throttled", {
          url: "U",
          until: script.throttled,
        });
    };
  return {
    tail: fetch("tail", script.tail),
    ...(script.scan === undefined ? {} : { scan: fetch("scan", script.scan) }),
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
  tasks?: Tasks;
  script: Script;
  budget?: number;
  runs?: number;
  expect: {
    summary?: {
      op?: Task.Op;
      end?: Engine.End["end"];
      pages?: number;
      entries?: number;
      bad?: number;
      until?: number;
    };
    calls?: string[];
    messages?: number[];
    gone?: number[];
    tasks?: Tasks;
    bad?: number[];
    marks?: [number, number][];
  };
};

const page = (cursor: string, ...ids: number[]): Step => ({ ids, cursor });

const runs: Run[] = [
  {
    name: "tail writes each page and its cursor",
    script: { tail: [page("A", 1), page("B", 2)] },
    expect: {
      summary: { op: "tail", end: "done", pages: 2, entries: 2, bad: 0 },
      calls: ["tail -"],
      messages: [1, 2],
      tasks: { tail: { cursor: "B", done: epoch } },
    },
  },
  {
    name: "the budget stops between pages",
    script: { tail: [page("A", 1), page("B", 2)] },
    budget: 1,
    expect: {
      summary: { end: "budget", pages: 1 },
      messages: [1],
      tasks: { tail: { cursor: "A", done: null } },
    },
  },
  {
    name: "a run resumes from the saved cursor",
    tasks: { tail: { cursor: "A" } },
    script: { tail: [page("A", 1), page("B", 2)] },
    expect: { calls: ["tail A"], messages: [2] },
  },
  {
    name: "a source with a scan scans first",
    script: { tail: [page("A", 1)], scan: [page("B", 2)] },
    expect: {
      summary: { op: "scan", end: "done" },
      calls: ["scan -"],
      messages: [2],
      tasks: { scan: { cursor: null, done: epoch } },
    },
  },
  {
    name: "a finished scan leaves what it did not see as it was",
    rows: { messages: [message({ id: 1 }), message({ id: 2 })] },
    script: { tail: [], scan: [page("A", 1)] },
    expect: { summary: { end: "done" }, messages: [1, 2], gone: [] },
  },
  {
    name: "a scan resumes across runs until it finishes",
    script: { tail: [], scan: [page("A", 1), page("B", 3)] },
    budget: 1,
    runs: 3,
    expect: {
      summary: { op: "scan", end: "done" },
      calls: ["scan -", "scan A", "scan B"],
      messages: [1, 3],
      tasks: { scan: { cursor: null, done: epoch } },
    },
  },
  {
    name: "a page's marks are saved with it",
    script: {
      tail: [{ ids: [1], cursor: "A", marks: [{ id: 5, value: 9 }] }],
    },
    expect: { marks: [[5, 9]] },
  },
  {
    name: "a throttled fetch saves when to come back",
    script: { tail: [page("A", 1)], throttled: epoch + 5 },
    expect: {
      summary: { end: "waiting", until: epoch + 5, pages: 1 },
      messages: [1],
      tasks: { tail: { cursor: "A", wait: epoch + 5, done: null } },
    },
  },
  {
    name: "a waiting op fetches nothing",
    tasks: { tail: { wait: epoch + 5 } },
    script: { tail: [page("A", 1)] },
    expect: {
      summary: { end: "waiting", until: epoch + 5, pages: 0 },
      calls: [],
      messages: [],
    },
  },
  {
    name: "a finished run clears the wait",
    tasks: { tail: { wait: epoch - 5 } },
    script: { tail: [page("A", 1)] },
    expect: { tasks: { tail: { wait: null } } },
  },
  {
    name: "an unreadable entry is kept raw and the cursor moves on",
    script: { tail: [{ ids: [1, 2], cursor: "A", bad: [2] }] },
    expect: {
      summary: { entries: 2, bad: 1 },
      messages: [1],
      bad: [2],
      tasks: { tail: { cursor: "A" } },
    },
  },
];

Testing.each("Engine.run", runs, async (it) => {
  const at = Testing.scope(it.rows);
  seed(at, it.tasks);
  const calls: string[] = [];
  const d = {
    at,
    source: source(it.script, calls),
    http: Testing.http,
    clock: Testing.clock(),
  };
  const o = { ...Engine.defaults, budget: it.budget ?? 10 };
  const summaries: Engine.Summary[] = [];
  for (const _ of Array.from({ length: it.runs ?? 1 }))
    summaries.push(await Engine.run(d, o));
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
  if (e.tasks !== undefined) expect(Task.get(at)).toMatchObject(e.tasks);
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
  tasks: Tasks;
  bad: Raw.Bad[];
  expect: Engine.Status;
};

const idle: Task.State = { cursor: null, wait: null, done: null };

const statuses: Status[] = [
  {
    name: "counts and task state",
    rows: {
      threads: [Testing.thread({ id: 1 })],
      messages: [message({ id: 1 }), message({ id: 2 })],
    },
    tasks: { tail: { done: epoch } },
    bad: [{ kind: "A", id: 1, reason: "R" }],
    expect: {
      threads: 1,
      messages: 2,
      bad: 1,
      tasks: { tail: { ...idle, done: epoch }, scan: idle },
    },
  },
];

Testing.each("Engine.status", statuses, (it) => {
  const at = Testing.scope(it.rows);
  Testing.scope(it.rows, "b", at.db);
  seed(at, it.tasks);
  Raw.put(
    at,
    it.bad.map((bad) => ({ kind: bad.kind, id: bad.id, body: null })),
    it.bad,
  );
  expect(Engine.status(at)).toEqual(it.expect);
});
