import { expect } from "bun:test";
import { Fail } from "../src/fail";
import type { Store } from "../src/store";
import { Thread } from "../src/thread";
import { Testing } from "./testing";

const { thread, message } = Testing;

const reply = (
  id: number,
  parent: number | null,
  extra: Partial<Store.Message> = {},
) => message({ id, thread: 1, parent, text: "C", time: id, ...extra });

const rows: Partial<Store.Rows> = {
  containers: [{ id: 1, name: "S" }],
  authors: [{ id: 1, name: "N", bot: 0 }],
  threads: [
    thread({ id: 1, container: 1, author: 1, title: "T", kids: "[3,2]" }),
    thread({ id: 30 }),
    thread({ id: 60 }),
  ],
  messages: [
    reply(2, null),
    reply(3, null, { author: 1 }),
    reply(4, 3),
    reply(5, 4),
    reply(6, 2, { gone: 1 }),
    reply(7, 6),
    reply(8, null, { gone: 1 }),
    reply(9, null, { gone: 1, text: null }),
    reply(10, 9),
    message({ id: 21, parent: 20 }),
    message({ id: 22, parent: 21 }),
    message({ id: 31, thread: 30, time: 2 }),
    message({ id: 32, thread: 30, time: 1 }),
    message({ id: 33, thread: 30, time: 2 }),
    message({ id: 41, thread: 40 }),
    message({ id: 61, thread: 60, kids: "[63,62]" }),
    message({ id: 62, thread: 60, parent: 61, time: 1 }),
    message({ id: 63, thread: 60, parent: 61, time: 2 }),
  ],
};

type Test = {
  name: string;
  at: Thread.At;
  options?: Partial<Thread.Options>;
  expect: {
    rows?: [number, number, number][];
    next?: number | null;
    gone?: number;
    path?: number[];
    head?: Partial<Thread.Head> | null;
    focus?: number | null;
    first?: Partial<Thread.Post>;
    error?: Fail.Kind;
  };
};

const tests: Test[] = [
  {
    name: "ranked replies first, then the rest by time",
    at: { thread: 1 },
    expect: {
      rows: [
        [3, 1, 0],
        [4, 2, 0],
        [5, 3, 0],
        [2, 1, 0],
        [6, 2, 0],
        [7, 3, 0],
        [9, 1, 0],
        [10, 2, 0],
      ],
      path: [],
      focus: null,
    },
  },
  {
    name: "the head names its container and author",
    at: { thread: 1 },
    expect: { head: { id: 1, container: "S", by: "N", title: "T" } },
  },
  {
    name: "a post names its author",
    at: { thread: 1 },
    expect: { first: { id: 3, by: "N" } },
  },
  {
    name: "a gone reply without visible replies is left out and counted",
    at: { thread: 1 },
    expect: { gone: 1 },
  },
  {
    name: "gone replies are shown on request",
    at: { thread: 1 },
    options: { gone: true },
    expect: {
      rows: [
        [3, 1, 0],
        [4, 2, 0],
        [5, 3, 0],
        [2, 1, 0],
        [6, 2, 0],
        [7, 3, 0],
        [8, 1, 0],
        [9, 1, 0],
        [10, 2, 0],
      ],
      gone: 0,
    },
  },
  {
    name: "without a rank, replies run by time and then id",
    at: { thread: 30 },
    expect: {
      rows: [
        [32, 1, 0],
        [31, 1, 0],
        [33, 1, 0],
      ],
    },
  },
  {
    name: "replies under a message follow its rank",
    at: { thread: 60 },
    expect: {
      rows: [
        [61, 1, 0],
        [63, 2, 0],
        [62, 2, 0],
      ],
    },
  },
  {
    name: "depth folds deeper replies into a count",
    at: { thread: 1 },
    options: { depth: 2 },
    expect: {
      rows: [
        [3, 1, 0],
        [4, 2, 1],
        [2, 1, 0],
        [6, 2, 1],
        [9, 1, 0],
        [10, 2, 0],
      ],
    },
  },
  {
    name: "limit ends the window with a cursor",
    at: { thread: 1 },
    options: { limit: 2 },
    expect: {
      rows: [
        [3, 1, 0],
        [4, 2, 0],
      ],
      next: 4,
    },
  },
  {
    name: "after continues from the cursor",
    at: { thread: 1 },
    options: { limit: 2, after: 4 },
    expect: {
      rows: [
        [5, 3, 0],
        [2, 1, 0],
      ],
      next: 2,
    },
  },
  {
    name: "the last window has no cursor",
    at: { thread: 1 },
    options: { after: 7 },
    expect: {
      rows: [
        [9, 1, 0],
        [10, 2, 0],
      ],
      next: null,
    },
  },
  {
    name: "a cursor outside the window",
    at: { thread: 1 },
    options: { after: 8 },
    expect: { error: "not-in-thread" },
  },
  {
    name: "a message shows its thread, its ancestors, and its replies",
    at: { message: 4 },
    expect: { head: { id: 1 }, path: [3], focus: 4, rows: [[5, 1, 0]] },
  },
  {
    name: "a message without a thread still shows its replies",
    at: { message: 21 },
    expect: { head: null, path: [], focus: 21, rows: [[22, 1, 0]] },
  },
  {
    name: "messages show without their thread's row",
    at: { thread: 40 },
    expect: { head: null, rows: [[41, 1, 0]] },
  },
  {
    name: "unknown thread",
    at: { thread: 99 },
    expect: { error: "not-found" },
  },
  {
    name: "unknown message",
    at: { message: 99 },
    expect: { error: "not-found" },
  },
];

Testing.each("Thread.window", tests, async (it) => {
  const scope = Testing.scope(rows);
  const { value, error } = await Testing.outcome(
    () =>
      Thread.window(Thread.load(scope, it.at), {
        ...Thread.defaults,
        ...it.options,
      }),
    Fail.Error,
  );
  expect(error?.kind).toBe(it.expect.error);
  if (value === undefined) return;
  const e = it.expect;
  if (e.rows !== undefined)
    expect(value.rows.map((r) => [r.post.id, r.depth, r.folded])).toEqual(
      e.rows,
    );
  if (e.next !== undefined) expect(value.next).toBe(e.next);
  if (e.gone !== undefined) expect(value.gone).toBe(e.gone);
  if (e.path !== undefined) expect(value.path.map((p) => p.id)).toEqual(e.path);
  if (e.head === null) expect(value.head).toBeNull();
  if (e.head !== undefined && e.head !== null)
    expect(value.head).toMatchObject(e.head);
  if (e.focus !== undefined) expect(value.focus?.id ?? null).toBe(e.focus);
  if (e.first !== undefined) expect(value.rows[0]?.post).toMatchObject(e.first);
});
