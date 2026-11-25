import { expect } from "bun:test";
import type { Database } from "bun:sqlite";
import { Fail } from "@spigot/core/fail";
import { Discussion } from "../src/github/discussion/discussion";
import { Keep } from "@spigot/core/keep";
import type { Provider } from "@spigot/core/provider";
import type { Run } from "@spigot/core/run";
import { Store } from "@spigot/core/store";
import { Testing } from "@spigot/core/testing";
import { Fake } from "./testing";

const { thread, message, epoch } = Testing;

const at = (secs: number) =>
  new Date(epoch + secs * 1000).toISOString().replace(".000Z", "Z");

const user = { __typename: "User", login: "N", databaseId: 7 };

const category = { id: "K", name: "Q&A", slug: "q-a" };

const discussion = (number: number, extra = {}) => ({
  id: `D${number}`,
  number,
  title: "T",
  body: "B",
  author: user,
  createdAt: at(0),
  category,
  ...extra,
});

const comment = (id: number, number: number, extra = {}) => ({
  id: `C${id}`,
  databaseId: id,
  body: "C",
  author: user,
  createdAt: at(0),
  discussion: { number },
  replyTo: null,
  ...extra,
});

const reply = (id: number, number: number, to: number) =>
  comment(id, number, { replyTo: { databaseId: to } });

// A discussion as the server holds it: its hidden time, and each comment
// with the ids of its replies.
const held = (
  number: number,
  key: number,
  comments: [number, number[]][] = [],
): Fake.Discussion => ({
  ...discussion(number),
  key,
  comments: comments.map(([id, replies]) => ({
    ...comment(id, number),
    replies: replies.map((r) => reply(r, number, id)),
  })),
});

const range = (from: number, n: number) =>
  Array.from({ length: n }, (_, i) => from + i);

const config = (api: string): Discussion.Config => ({
  repo: "o/r",
  token: "T",
  api,
});

const sizes = { page: 2, comments: 2, replies: 2, chunk: 10 };

// Another run over the bench's index and file, as a later sync would make it,
// stopped once it has emitted `stop` pages, or failing to write page `fail`.
function again(
  b: Testing.Bench<Discussion.Config>,
  provider: Provider.Provider<Discussion.Config>,
  o: { d?: Run.Deps; stop?: number; fail?: number } = {},
): Provider.Ctx<Discussion.Config> {
  const halt = new AbortController();
  const d = { ...(o.d ?? Testing.deps()), signal: halt.signal };
  const state = { emitted: 0 };
  return {
    ...b.ctx,
    emit: (batch) => {
      if (state.emitted + 1 === o.fail) throw new Error("full");
      b.ctx.emit(batch);
      state.emitted += 1;
      if (state.emitted === o.stop) halt.abort();
    },
    http: Testing.client(provider.pace, d),
    signal: halt.signal,
  };
}

const kept = (db: Database): Record<string, Store.Id[]> => {
  const out: Record<string, Store.Id[]> = {};
  for (const entry of [...Keep.pages(db, 100)].flat())
    (out[entry.kind] ??= []).push(entry.id);
  return out;
};

type Read = {
  name: string;
  entries: Keep.Entry[];
  expect: { rows: Partial<Store.Rows>; bad?: [string, Store.Id][] };
};

const reads: Read[] = [
  {
    name: "a discussion becomes a thread in its category, and its author",
    entries: [{ kind: "discussion", id: 3, body: discussion(3) }],
    expect: {
      rows: {
        containers: [{ id: "K", name: "Q&A" }],
        authors: [{ id: 7, name: "N", bot: 0 }],
        threads: [
          thread({
            id: 3,
            container: "K",
            author: 7,
            time: epoch,
            title: "T",
            text: "B",
          }),
        ],
      },
    },
  },
  {
    name: "a comment becomes a message in its discussion's thread",
    entries: [{ kind: "comment", id: 10, body: comment(10, 3) }],
    expect: {
      rows: {
        authors: [{ id: 7, name: "N", bot: 0 }],
        messages: [
          message({ id: 10, thread: 3, author: 7, time: epoch, text: "C" }),
        ],
      },
    },
  },
  {
    name: "a reply's parent is the comment it answers",
    entries: [{ kind: "comment", id: 11, body: reply(11, 3, 10) }],
    expect: {
      rows: {
        messages: [
          message({
            id: 11,
            thread: 3,
            parent: 10,
            author: 7,
            time: epoch,
            text: "C",
          }),
        ],
      },
    },
  },
  {
    name: "a bot account is a bot",
    entries: [
      {
        kind: "comment",
        id: 10,
        body: comment(10, 3, { author: { ...user, __typename: "Bot" } }),
      },
    ],
    expect: { rows: { authors: [{ id: 7, name: "N", bot: 1 }] } },
  },
  {
    name: "an account without a database id goes by its login",
    entries: [
      {
        kind: "comment",
        id: 10,
        body: comment(10, 3, {
          author: { __typename: "EnterpriseUserAccount", login: "E" },
        }),
      },
    ],
    expect: {
      rows: {
        authors: [{ id: "E", name: "E", bot: 0 }],
        messages: [
          message({ id: 10, thread: 3, author: "E", time: epoch, text: "C" }),
        ],
      },
    },
  },
  {
    name: "a deleted account leaves no author",
    entries: [
      { kind: "comment", id: 10, body: comment(10, 3, { author: null }) },
    ],
    expect: {
      rows: {
        authors: [],
        messages: [message({ id: 10, thread: 3, time: epoch, text: "C" })],
      },
    },
  },
  {
    name: "an empty body is no text",
    entries: [
      { kind: "comment", id: 10, body: comment(10, 3, { body: "" }) },
      { kind: "discussion", id: 3, body: discussion(3, { body: "" }) },
    ],
    expect: {
      rows: {
        threads: [
          thread({
            id: 3,
            container: "K",
            author: 7,
            time: epoch,
            title: "T",
          }),
        ],
        messages: [message({ id: 10, thread: 3, author: 7, time: epoch })],
      },
    },
  },
  {
    name: "an unreadable entry is set aside",
    entries: [
      { kind: "discussion", id: 3, body: { number: 3 } },
      { kind: "comment", id: 10, body: comment(10, 3) },
    ],
    expect: {
      rows: {
        threads: [],
        messages: [
          message({ id: 10, thread: 3, author: 7, time: epoch, text: "C" }),
        ],
      },
      bad: [["discussion", 3]],
    },
  },
  {
    name: "an unknown kind is set aside",
    entries: [{ kind: "label", id: 1, body: {} }],
    expect: { rows: {}, bad: [["label", 1]] },
  },
];

Testing.each("Discussion.read", reads, (it) => {
  const { batch, bad } = Keep.read(Discussion.readers, it.entries);
  for (const table of Object.keys(it.expect.rows) as (keyof Store.Rows)[])
    expect(batch[table]).toEqual(it.expect.rows[table]!);
  expect(bad.map((b) => [b.kind, b.id])).toEqual(it.expect.bad ?? []);
});

type Tail = {
  name: string;
  runs: { server: Fake.Discussion[]; stop?: number; fail?: number }[];
  expect: { hits: string[][]; kept: Record<string, Store.Id[]> };
};

const tails: Tail[] = [
  {
    name: "a first run takes every discussion with its comments and replies, a page at a time",
    runs: [{ server: [held(1, 1, [[10, [11]]]), held(2, 2), held(3, 3)] }],
    expect: {
      hits: [["discussions -", "discussions 2/2"]],
      kept: { comment: [10, 11], discussion: [1, 2, 3] },
    },
  },
  {
    name: "comments past the first page are followed, each with its replies",
    runs: [
      {
        server: [
          held(1, 1, [
            [10, []],
            [12, []],
            [14, [15, 16, 17]],
          ]),
        ],
      },
    ],
    expect: {
      hits: [["discussions -", "comments 1 2", "replies 14 2"]],
      kept: { comment: [10, 12, 14, 15, 16, 17], discussion: [1] },
    },
  },
  {
    name: "replies past the first page are followed to their end",
    runs: [{ server: [held(1, 1, [[10, range(11, 103)]])] }],
    expect: {
      hits: [["discussions -", "replies 10 2", "replies 10 102"]],
      kept: { comment: range(10, 104), discussion: [1] },
    },
  },
  {
    name: "a later run asks after its cursor",
    runs: [
      { server: [held(1, 1), held(2, 2)] },
      { server: [held(1, 1), held(2, 2), held(3, 3)] },
    ],
    expect: {
      hits: [["discussions -"], ["discussions 2/2"]],
      kept: { discussion: [1, 2, 3] },
    },
  },
  {
    name: "a discussion touched since comes again with its new comments",
    runs: [
      { server: [held(1, 1), held(2, 2)] },
      { server: [held(2, 2), held(1, 3, [[10, [11]]])] },
    ],
    expect: {
      hits: [["discussions -"], ["discussions 2/2"]],
      kept: { comment: [10, 11], discussion: [1, 2] },
    },
  },
  {
    name: "a run that finds nothing new keeps its cursor",
    runs: [
      { server: [held(1, 1)] },
      { server: [held(1, 1)] },
      { server: [held(1, 1), held(2, 2)] },
    ],
    expect: {
      hits: [["discussions -"], ["discussions 1/1"], ["discussions 1/1"]],
      kept: { discussion: [1, 2] },
    },
  },
  {
    name: "a stopped run resumes after the last page it saved",
    runs: [
      { server: [held(1, 1), held(2, 2), held(3, 3)], stop: 1 },
      { server: [held(1, 1), held(2, 2), held(3, 3)] },
    ],
    expect: {
      hits: [["discussions -"], ["discussions 2/2"]],
      kept: { discussion: [1, 2, 3] },
    },
  },
  {
    name: "a page that fails to save is asked for again",
    runs: [
      { server: [held(1, 1), held(2, 2), held(3, 3)], fail: 2 },
      { server: [held(1, 1), held(2, 2), held(3, 3)] },
    ],
    expect: {
      hits: [["discussions -", "discussions 2/2"], ["discussions 2/2"]],
      kept: { discussion: [1, 2, 3] },
    },
  },
];

Testing.each("Discussion paging", tails, async (it) => {
  const state: Fake.Discussions = { discussions: [] };
  const fake = Fake.discussions(state);
  const provider = Discussion.provider(sizes);
  const b = Testing.bench(provider, config(fake.url));
  const runs = async () => {
    const hits: string[][] = [];
    for (const run of it.runs) {
      state.discussions = structuredClone(run.server);
      fake.hits.length = 0;
      const { error } = await Testing.outcome(
        () => provider.run(again(b, provider, run)),
        Error,
      );
      expect(error?.message).toBe(run.fail === undefined ? undefined : "full");
      hits.push([...fake.hits]);
    }
    return hits;
  };
  const hits = await runs().finally(fake.stop);
  expect({ hits, kept: kept(b.ctx.db) }).toEqual(it.expect);
});

type Refusal = {
  name: string;
  server: Fake.Discussions;
  remaining: number;
  expect: { hits: string[]; error?: string; resumed: number };
};

const hour = 3_600_000;

const refusals: Refusal[] = [
  {
    name: "a spent quota answered with a 200 is waited out and asked again",
    server: { discussions: [held(1, 1)] },
    remaining: 0,
    expect: { hits: ["refused", "discussions -"], resumed: 1 },
  },
  {
    name: "any other error fails the run",
    server: { discussions: [], missing: true },
    remaining: 10,
    expect: {
      hits: ["discussions -"],
      error: "returned something unexpected: no such repository",
      resumed: -1,
    },
  },
];

Testing.each("Discussion refusals", refusals, async (it) => {
  const d = Testing.deps();
  const reset = epoch + hour;
  const meter = Fake.meter(d.clock, {
    limit: 10,
    remaining: it.remaining,
    reset,
  });
  const fake = Fake.discussions(it.server, meter);
  const provider = Discussion.provider(sizes);
  const b = Testing.bench(provider, config(fake.url));
  const { error } = await Testing.outcome(
    () => provider.run(again(b, provider, { d })),
    Fail.Error,
  ).finally(fake.stop);
  expect({
    hits: fake.hits,
    error: error?.message.split(" ").slice(2).join(" "),
    resumed: meter.times.findIndex((time) => time >= reset),
  }).toEqual({ error: undefined, ...it.expect });
});

Testing.each(
  "Discussion replay",
  [{ name: "replay rebuilds the rows from what was kept, fetching nothing" }],
  async () => {
    const state: Fake.Discussions = {
      discussions: [held(1, 1, [[10, [11]]]), held(2, 2)],
    };
    const fake = Fake.discussions(state);
    const provider = Discussion.provider(sizes);
    const b = Testing.bench(provider, config(fake.url));
    const runs = async () => {
      await provider.run(again(b, provider));
      const before = Testing.dump(b.at);
      const sent = fake.hits.length;
      Store.clear(b.at);
      await provider.replay!(again(b, provider));
      return { before, replayed: fake.hits.length - sent };
    };
    const { before, replayed } = await runs().finally(fake.stop);
    expect({ rows: Testing.dump(b.at), replayed }).toEqual({
      rows: before,
      replayed: 0,
    });
    expect(Testing.ids(b.at, "messages")).toEqual([10, 11]);
  },
);

type Configured = { name: string; config: unknown; ok: boolean };

const configs: Configured[] = [
  { name: "a repo and a token", config: { repo: "o/r", token: "T" }, ok: true },
  { name: "a token is needed", config: { repo: "o/r" }, ok: false },
];

Testing.each("Discussion.Config", configs, (it) => {
  expect(Discussion.Config.safeParse(it.config).success).toBe(it.ok);
});

type Link = { name: string; at: Provider.Link; expect: string };

const links: Link[] = [
  {
    name: "a discussion",
    at: { thread: 3 },
    expect: "https://github.com/o/r/discussions/3",
  },
  {
    name: "a comment",
    at: { thread: 3, message: 10 },
    expect: "https://github.com/o/r/discussions/3#discussioncomment-10",
  },
];

Testing.each("Discussion link", links, (it) => {
  expect(Discussion.provider().link!(config("http://g"), it.at)).toBe(
    it.expect,
  );
});
