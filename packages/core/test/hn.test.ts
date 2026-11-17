import { expect } from "bun:test";
import { Hn } from "../src/hn/hn";
import { Id } from "../src/id";
import type { Raw } from "../src/raw";
import type { Store } from "../src/store";
import { Testing } from "./testing";

const { thread, message } = Testing;

const story = (id: number, extra = {}) => ({
  id,
  type: "story",
  time: 1,
  by: "A",
  title: "T",
  score: 1,
  ...extra,
});

const comment = (id: number, parent: number, extra = {}) => ({
  id,
  type: "comment",
  time: 1,
  by: "A",
  parent,
  text: "C",
  ...extra,
});

const config = (api: string, extra = {}): Hn.Config => ({
  kind: "hn",
  api,
  from: 1,
  refresh: 0,
  ...extra,
});

const A = () => Id.hash("A");

const reply = (id: number, extra: Partial<Store.Message> = {}) =>
  message({ id, thread: 1, author: A(), time: 1000, text: "C", ...extra });

type Normal = {
  name: string;
  rows?: Partial<Store.Rows>;
  items: (Record<string, unknown> & { id: number })[];
  expect: { rows: Partial<Store.Rows>; bad?: number[] };
};

const normals: Normal[] = [
  {
    name: "a story becomes a thread and its author",
    items: [story(1, { url: "https://u", kids: [3, 2] })],
    expect: {
      rows: {
        authors: [{ id: A(), name: "A", bot: 0 }],
        threads: [
          thread({
            id: 1,
            author: A(),
            time: 1000,
            title: "T",
            link: "https://u",
            score: 1,
            kids: "[3,2]",
          }),
        ],
      },
    },
  },
  {
    name: "html becomes plain text",
    items: [story(1, { text: "B<p>C" })],
    expect: {
      rows: {
        threads: [
          thread({
            id: 1,
            author: A(),
            time: 1000,
            title: "T",
            text: "B\n\nC",
            score: 1,
          }),
        ],
      },
    },
  },
  {
    name: "a job is a thread",
    items: [story(1, { type: "job" })],
    expect: {
      rows: {
        threads: [
          thread({ id: 1, author: A(), time: 1000, title: "T", score: 1 }),
        ],
      },
    },
  },
  {
    name: "a reply to the story is a top-level message in its thread",
    items: [story(1), comment(2, 1)],
    expect: { rows: { messages: [reply(2)] } },
  },
  {
    name: "a reply to a comment joins that comment's thread",
    items: [story(1), comment(2, 1), comment(3, 2)],
    expect: { rows: { messages: [reply(2), reply(3, { parent: 2 })] } },
  },
  {
    name: "the story and the parent can already be held",
    rows: {
      threads: [thread({ id: 1 })],
      messages: [message({ id: 2, thread: 1 })],
    },
    items: [comment(3, 2), comment(4, 1)],
    expect: { rows: { messages: [reply(3, { parent: 2 }), reply(4)] } },
  },
  {
    name: "a reply to something not held has no thread",
    items: [comment(3, 2)],
    expect: { rows: { messages: [reply(3, { thread: null, parent: 2 })] } },
  },
  {
    name: "a comment keeps its replies in rank order",
    items: [story(1), comment(2, 1, { kids: [5, 4] })],
    expect: { rows: { messages: [reply(2, { kids: "[5,4]" })] } },
  },
  {
    name: "a poll option is a message in its poll's thread",
    items: [
      story(1, { type: "poll" }),
      { id: 2, type: "pollopt", time: 1, by: "A", poll: 1, text: "C" },
    ],
    expect: { rows: { messages: [reply(2)] } },
  },
  {
    name: "dead and deleted items are gone",
    items: [
      story(1, { dead: true }),
      { id: 2, type: "comment", time: 1, parent: 1, deleted: true },
    ],
    expect: {
      rows: {
        threads: [
          thread({
            id: 1,
            author: A(),
            time: 1000,
            title: "T",
            score: 1,
            gone: 1,
          }),
        ],
        messages: [message({ id: 2, thread: 1, time: 1000, gone: 1 })],
      },
    },
  },
  {
    name: "an unreadable item is set aside",
    items: [{ id: 1, score: "A" }, story(2)],
    expect: {
      rows: {
        threads: [
          thread({ id: 2, author: A(), time: 1000, title: "T", score: 1 }),
        ],
      },
      bad: [1],
    },
  },
];

Testing.each("Hn normalize", normals, (it) => {
  const entries = it.items.map(
    (body): Raw.Entry => ({ kind: "item", id: body.id, body }),
  );
  const { rows, bad } = Hn.source(config("http://h")).normalize(
    Testing.scope(it.rows),
    entries,
  );
  for (const table of Object.keys(it.expect.rows) as (keyof Store.Rows)[])
    expect(rows[table]).toEqual(it.expect.rows[table]!);
  expect(bad.map((b) => b.id)).toEqual(it.expect.bad ?? []);
});

const day = 86_400_000;
const item = (id: number) => `/item/${id}.json`;
const max = "/maxitem.json";

type Tail = {
  name: string;
  rows?: Partial<Store.Rows>;
  before?: Testing.Hn;
  server: Testing.Hn;
  config?: Partial<Hn.Config>;
  expect: { hits: string[]; fetched: Record<string, number[]>; pages?: number };
};

const three = { 1: story(1), 2: story(2), 3: story(3) };

const tails: Tail[] = [
  {
    name: "an empty store starts at from",
    server: { items: three, max: 3 },
    config: { from: 2 },
    expect: { hits: [max, item(2), item(3)], fetched: { item: [2, 3] } },
  },
  {
    name: "ids are fetched a chunk to a page",
    server: { items: three, max: 3 },
    expect: {
      hits: [max, item(1), item(2), item(3)],
      fetched: { item: [1, 2, 3] },
      pages: 2,
    },
  },
  {
    name: "ids the api does not have are skipped",
    server: { items: { 1: story(1), 3: story(3) }, max: 3 },
    expect: {
      hits: [max, item(1), item(2), item(3)],
      fetched: { item: [1, 3] },
    },
  },
  {
    name: "a later run resumes after the last id",
    before: { items: three, max: 2 },
    server: { items: three, max: 3 },
    expect: { hits: [max, item(3)], fetched: { item: [3] } },
  },
  {
    name: "refresh refetches the days before the newest item held",
    rows: {
      threads: [thread({ id: 1, time: 0 }), thread({ id: 2, time: 3 * day })],
    },
    before: { items: three, max: 2 },
    server: { items: three, max: 3 },
    config: { refresh: 2 },
    expect: { hits: [max, item(2), item(3)], fetched: { item: [2, 3] } },
  },
];

Testing.each("Hn tail", tails, async (it) => {
  const state: Testing.Hn = { ...(it.before ?? it.server) };
  const fake = Testing.hn(state);
  const source = Hn.source(config(fake.url, it.config), {
    concurrency: 2,
    chunk: 2,
  });
  const ctx = Testing.ctx(Testing.scope(it.rows));
  const before =
    it.before === undefined ? [] : await Testing.pages(source.tail(ctx, null));
  Object.assign(state, it.server);
  fake.hits.length = 0;
  const pages = await Testing.pages(
    source.tail(ctx, before.at(-1)?.cursor ?? null),
  ).finally(fake.stop);
  expect({
    hits: fake.hits.toSorted(),
    fetched: Testing.fetched(pages),
  }).toEqual({ hits: it.expect.hits.toSorted(), fetched: it.expect.fetched });
  if (it.expect.pages !== undefined) expect(pages.length).toBe(it.expect.pages);
});
