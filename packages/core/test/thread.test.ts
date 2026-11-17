import { expect } from "bun:test";
import { Fail } from "../src/fail";
import { Store } from "../src/store";
import { Thread } from "../src/thread";
import { Testing } from "./testing";

const { thread, message } = Testing;

const reply = (
  id: Store.Id,
  parent: Store.Id | null,
  time: number,
  extra: Partial<Store.Message> = {},
) => message({ id, thread: 1, parent, text: "C", time, ...extra });

const chat = "304/B C";

const rows: Partial<Store.Rows> = {
  containers: [{ id: 1, name: "S" }],
  authors: [{ id: 1, name: "N", bot: 0 }],
  threads: [
    thread({ id: 1, container: 1, author: 1, title: "T", text: "R", time: 1 }),
    thread({ id: chat, container: 1, title: "Z" }),
    thread({ id: 50 }),
    thread({ id: 60 }),
  ],
  messages: [
    reply(2, null, 20),
    reply(3, null, 10, { author: 1 }),
    reply(4, 3, 30),
    reply(5, 4, 40),
    reply(6, 2, 50),
    reply(7, 6, 60),
    reply(8, 1, 70),
    reply(9, 99, 80),
    message({ id: 31, thread: chat, time: 200 }),
    message({ id: 32, thread: chat, time: 100 }),
    message({ id: 33, thread: chat, time: 200 }),
    message({ id: 21, parent: 20 }),
    message({ id: 22, parent: 21, text: "M" }),
    message({ id: 23, parent: 22 }),
    message({ id: 41, thread: 40, time: 1 }),
    message({ id: 42, thread: 40, parent: 41, time: 2 }),
    message({ id: "b", thread: 50, time: 2 }),
    message({ id: "a", thread: 50, time: 1 }),
    message({ id: "c", thread: 50, time: 3 }),
  ],
};

const other: Partial<Store.Rows> = {
  threads: [thread({ id: 1, title: "O" })],
  messages: [message({ id: 100, thread: 1 })],
};

type Test = {
  name: string;
  at: Thread.At;
  source?: string;
  options?: Partial<Thread.Options>;
  expect: {
    rows?: [Store.Id, number, number][];
    next?: Store.Id | null;
    total?: number;
    replies?: number;
    path?: Store.Id[];
    head?: Partial<Thread.Head> | null;
    thread?: Store.Id | null;
    focus?: Store.Id | null;
    flat?: boolean;
    first?: Thread.Post;
    error?: Fail.Kind;
  };
};

const nested: [Store.Id, number, number][] = [
  [3, 1, 0],
  [4, 2, 0],
  [5, 3, 0],
  [2, 1, 0],
  [6, 2, 0],
  [7, 3, 0],
  [8, 1, 0],
  [9, 1, 0],
];

const tests: Test[] = [
  {
    name: "replies nest under what they answer, by time and then id",
    at: { thread: 1 },
    expect: {
      rows: nested,
      total: 8,
      replies: 8,
      next: null,
      path: [],
      focus: null,
      thread: 1,
      flat: false,
    },
  },
  {
    name: "the head names its container and author",
    at: { thread: 1 },
    expect: {
      head: { id: 1, container: "S", by: "N", title: "T", text: "R", time: 1 },
    },
  },
  {
    name: "a post names its author",
    at: { thread: 1 },
    expect: { first: { id: 3, parent: null, by: "N", text: "C", time: 10 } },
  },
  {
    name: "a reply to a message that is not held hangs at the top",
    at: { thread: 1 },
    options: { after: 8 },
    expect: { rows: [[9, 1, 0]] },
  },
  {
    name: "a flat thread runs by time and then id",
    at: { thread: chat },
    expect: {
      rows: [
        [32, 1, 0],
        [31, 1, 0],
        [33, 1, 0],
      ],
      flat: true,
      thread: chat,
    },
  },
  {
    name: "a thread without a time starts at its first message",
    at: { thread: chat },
    expect: { head: { id: chat, title: "Z", time: 100, text: null } },
  },
  {
    name: "string message ids order and page",
    at: { thread: 50 },
    options: { limit: 1, after: "a" },
    expect: { rows: [["b", 1, 0]], next: "b" },
  },
  {
    name: "a thread with no messages",
    at: { thread: 60 },
    expect: { rows: [], total: 0, replies: 0, next: null, head: { id: 60 } },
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
        [8, 1, 0],
        [9, 1, 0],
      ],
      total: 6,
      replies: 8,
    },
  },
  {
    name: "depth 0 shows every level",
    at: { thread: 1 },
    options: { depth: 0 },
    expect: { rows: nested },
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
        [8, 1, 0],
        [9, 1, 0],
      ],
      next: null,
    },
  },
  {
    name: "a cursor that is folded away",
    at: { thread: 1 },
    options: { depth: 2, after: 5 },
    expect: { error: "not-in-thread" },
  },
  {
    name: "a cursor outside the thread",
    at: { thread: 1 },
    options: { after: 31 },
    expect: { error: "not-in-thread" },
  },
  {
    name: "a message shows its thread, its ancestors, and its replies",
    at: { message: 4 },
    expect: {
      head: { id: 1 },
      thread: 1,
      path: [3],
      focus: 4,
      rows: [[5, 1, 0]],
      replies: 1,
      flat: false,
    },
  },
  {
    name: "a message in a flat thread is followed by the messages after it",
    at: { message: 31 },
    expect: {
      head: { id: chat },
      path: [],
      focus: 31,
      rows: [[33, 1, 0]],
      flat: true,
    },
  },
  {
    name: "the last message in a flat thread",
    at: { message: 33 },
    expect: { focus: 33, rows: [], total: 0 },
  },
  {
    name: "a message without a thread shows what it answers and its replies",
    at: { message: 22 },
    expect: {
      head: null,
      thread: null,
      path: [21],
      focus: 22,
      rows: [[23, 1, 0]],
      flat: false,
    },
  },
  {
    name: "messages show without their thread's row",
    at: { thread: 40 },
    expect: {
      head: null,
      thread: 40,
      rows: [
        [41, 1, 0],
        [42, 2, 0],
      ],
    },
  },
  {
    name: "a message whose thread is not held",
    at: { message: 41 },
    expect: { head: null, thread: 40, focus: 41, rows: [[42, 1, 0]] },
  },
  {
    name: "a thread keeps to its own source",
    at: { thread: 1 },
    source: "b",
    expect: { head: { title: "O" }, rows: [[100, 1, 0]] },
  },
  {
    name: "a string id is not the number it spells",
    at: { thread: "1" },
    expect: { error: "not-found" },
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
  const db = Store.open(":memory:");
  const scopes = {
    a: Testing.scope(rows, "a", db),
    b: Testing.scope(other, "b", db),
  };
  const scope = scopes[(it.source ?? "a") as keyof typeof scopes];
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
  if (e.total !== undefined) expect(value.total).toBe(e.total);
  if (e.replies !== undefined) expect(value.replies).toBe(e.replies);
  if (e.path !== undefined) expect(value.path.map((p) => p.id)).toEqual(e.path);
  if (e.head === null) expect(value.head).toBeNull();
  if (e.head !== undefined && e.head !== null)
    expect(value.head).toMatchObject(e.head);
  if (e.thread !== undefined) expect(value.thread).toBe(e.thread);
  if (e.focus !== undefined) expect(value.focus?.id ?? null).toBe(e.focus);
  if (e.flat !== undefined) expect(value.flat).toBe(e.flat);
  if (e.first !== undefined) expect(value.rows[0]?.post).toEqual(e.first);
});
