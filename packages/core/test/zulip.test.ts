import { expect } from "bun:test";
import type { Raw } from "../src/raw";
import type { Store } from "../src/store";
import type { Api } from "../src/zulip/api";
import { Zulip } from "../src/zulip/zulip";
import { Testing } from "./testing";

const { thread, message } = Testing;

type Same = {
  name: string;
  a: [number, string];
  b: [number, string];
  expect: boolean;
};

const sames: Same[] = [
  {
    name: "a resolved topic is the same thread",
    a: [1, "A"],
    b: [1, "✔ A"],
    expect: true,
  },
  { name: "another topic", a: [1, "A"], b: [1, "B"], expect: false },
  {
    name: "the same topic in another stream",
    a: [1, "A"],
    b: [2, "A"],
    expect: false,
  },
];

Testing.each("Zulip.thread", sames, (it) => {
  expect(Zulip.thread(...it.a) === Zulip.thread(...it.b)).toBe(it.expect);
});

type Plan = {
  name: string;
  topics: Api.Topic[];
  held: [string, number][];
  expect: Zulip.Want[];
};

const plans: Plan[] = [
  {
    name: "an unknown topic is wanted whole",
    topics: [{ name: "A", max_id: 2 }],
    held: [],
    expect: [{ topic: "A", anchor: 0 }],
  },
  {
    name: "a topic with newer messages is wanted after the last one held",
    topics: [{ name: "A", max_id: 5 }],
    held: [["A", 2]],
    expect: [{ topic: "A", anchor: 2 }],
  },
  {
    name: "a topic that is up to date is not wanted",
    topics: [{ name: "A", max_id: 2 }],
    held: [["A", 2]],
    expect: [],
  },
  {
    name: "a resolved topic continues its thread under the new name",
    topics: [{ name: "✔ A", max_id: 5 }],
    held: [["A", 2]],
    expect: [{ topic: "✔ A", anchor: 2 }],
  },
  {
    name: "a renamed topic is wanted whole",
    topics: [{ name: "B", max_id: 2 }],
    held: [["A", 2]],
    expect: [{ topic: "B", anchor: 0 }],
  },
  {
    name: "a topic that lost messages is not wanted",
    topics: [{ name: "A", max_id: 1 }],
    held: [["A", 2]],
    expect: [],
  },
];

Testing.each("Zulip.plan", plans, (it) => {
  const heads = new Map(
    it.held.map(([topic, last]) => [Zulip.thread(1, topic), last]),
  );
  expect(Zulip.plan(1, it.topics, heads)).toEqual(it.expect);
});

const config = (site: string, streams?: string[]): Zulip.Config => ({
  kind: "zulip",
  site,
  ...(streams === undefined ? {} : { streams }),
});

const post = (id: number, stream_id = 1, subject = "A") => ({
  id,
  stream_id,
  subject,
  sender_id: 7,
  timestamp: 5,
  content: "C",
});

const entry = (body: { id: number }): Raw.Entry => ({
  kind: "message",
  id: body.id,
  body,
});

type Normal = {
  name: string;
  entries: Raw.Entry[];
  expect: { rows: Partial<Store.Rows>; bad?: [string, number][] };
};

const A = () => Zulip.thread(1, "A");

const normals: Normal[] = [
  {
    name: "a message becomes a message and its thread",
    entries: [entry(post(9))],
    expect: {
      rows: {
        threads: [thread({ id: A(), container: 1, title: "A" })],
        messages: [
          message({ id: 9, thread: A(), author: 7, time: 5000, text: "C" }),
        ],
      },
    },
  },
  {
    name: "a resolved topic keeps its thread and shows its name",
    entries: [entry(post(9, 1, "✔ A"))],
    expect: {
      rows: { threads: [thread({ id: A(), container: 1, title: "✔ A" })] },
    },
  },
  {
    name: "messages of one topic share one thread row",
    entries: [entry(post(9)), entry(post(10))],
    expect: {
      rows: { threads: [thread({ id: A(), container: 1, title: "A" })] },
    },
  },
  {
    name: "a user becomes an author",
    entries: [
      {
        kind: "user",
        id: 7,
        body: { user_id: 7, full_name: "N", is_bot: true },
      },
    ],
    expect: { rows: { authors: [{ id: 7, name: "N", bot: 1 }] } },
  },
  {
    name: "a stream becomes a container",
    entries: [{ kind: "stream", id: 1, body: { stream_id: 1, name: "S" } }],
    expect: { rows: { containers: [{ id: 1, name: "S" }] } },
  },
  {
    name: "an unreadable entry is set aside",
    entries: [entry({ id: 9 }), entry(post(10))],
    expect: {
      rows: {
        messages: [
          message({ id: 10, thread: A(), author: 7, time: 5000, text: "C" }),
        ],
      },
      bad: [["message", 9]],
    },
  },
];

Testing.each("Zulip normalize", normals, (it) => {
  const { rows, bad } = Zulip.source(config("http://z")).normalize(
    Testing.db(),
    it.entries,
  );
  for (const table of Object.keys(it.expect.rows) as (keyof Store.Rows)[])
    expect(rows[table]).toEqual(it.expect.rows[table]!);
  expect(bad.map((b) => [b.kind, b.id])).toEqual(it.expect.bad ?? []);
});

const S = { stream_id: 1, name: "S" };
const T = { stream_id: 2, name: "T" };
const N = { user_id: 7, full_name: "N", is_bot: false };

type Tail = {
  name: string;
  rows?: Partial<Store.Rows>;
  server: Testing.Zulip;
  streams?: string[];
  page?: number;
  expect: { hits: string[]; fetched: Record<string, number[]> };
};

const tails: Tail[] = [
  {
    name: "users and streams come first, then each wanted topic",
    server: { streams: [S], users: [N], messages: [post(1), post(2)] },
    expect: {
      hits: ["users", "streams", "topics 1", "messages 1 A 0"],
      fetched: { user: [7], stream: [1], message: [1, 2] },
    },
  },
  {
    name: "a held topic is fetched after its last message",
    rows: { messages: [message({ id: 1, thread: Zulip.thread(1, "A") })] },
    server: { streams: [S], users: [N], messages: [post(1), post(2)] },
    expect: {
      hits: ["users", "streams", "topics 1", "messages 1 A 1"],
      fetched: { user: [7], stream: [1], message: [2] },
    },
  },
  {
    name: "a long topic is fetched in pages",
    server: { streams: [S], users: [N], messages: [post(1), post(2), post(3)] },
    page: 2,
    expect: {
      hits: [
        "users",
        "streams",
        "topics 1",
        "messages 1 A 0",
        "messages 1 A 2",
      ],
      fetched: { user: [7], stream: [1], message: [1, 2, 3] },
    },
  },
  {
    name: "only the configured streams are read",
    server: { streams: [S, T], users: [N], messages: [post(1), post(2, 2)] },
    streams: ["S"],
    expect: {
      hits: ["users", "streams", "topics 1", "messages 1 A 0"],
      fetched: { user: [7], stream: [1], message: [1] },
    },
  },
];

Testing.each("Zulip tail", tails, async (it) => {
  const fake = Testing.zulip(it.server);
  const source = Zulip.source(config(fake.url, it.streams), {
    page: it.page ?? 10,
  });
  const pages = await Testing.pages(
    source.tail(Testing.ctx(Testing.db(it.rows)), null),
  ).finally(fake.stop);
  expect({ hits: fake.hits, fetched: Testing.fetched(pages) }).toEqual(
    it.expect,
  );
});

type Scan = {
  name: string;
  server: Testing.Zulip;
  resume?: number;
  expect: { hits: string[]; fetched: Record<string, number[]> };
};

const busy: Testing.Zulip = {
  streams: [S, T],
  users: [N],
  messages: [post(1), post(2, 1, "B"), post(3), post(4, 2)],
};

const scans: Scan[] = [
  {
    name: "every stream is read from its start, whatever the topic",
    server: busy,
    expect: {
      hits: [
        "users",
        "streams",
        "messages 1 * 0",
        "messages 1 * 2",
        "messages 2 * 0",
      ],
      fetched: { user: [7], stream: [1, 2], message: [1, 2, 3, 4] },
    },
  },
  {
    name: "a resumed scan continues after the last message it yielded",
    server: busy,
    resume: 2,
    expect: {
      hits: ["messages 1 * 2", "messages 2 * 0"],
      fetched: { message: [3, 4] },
    },
  },
];

const has = (id: number) => (page: { entries: Raw.Entry[] }) =>
  page.entries.some((e) => e.kind === "message" && e.id === id);

Testing.each("Zulip scan", scans, async (it) => {
  const fake = Testing.zulip(it.server);
  const source = Zulip.source(config(fake.url), { page: 2 });
  const ctx = Testing.ctx(Testing.db());
  const before =
    it.resume === undefined
      ? []
      : await Testing.pages(source.scan!(ctx, null), has(it.resume));
  fake.hits.length = 0;
  const pages = await Testing.pages(
    source.scan!(ctx, before.at(-1)?.cursor ?? null),
  ).finally(fake.stop);
  expect({ hits: fake.hits, fetched: Testing.fetched(pages) }).toEqual(
    it.expect,
  );
});
