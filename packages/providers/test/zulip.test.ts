import { expect } from "bun:test";
import type { Database } from "bun:sqlite";
import { Keep } from "@spigot/core/keep";
import { Provider } from "@spigot/core/provider";
import { State } from "@spigot/core/state";
import { Store } from "@spigot/core/store";
import { Zulip } from "../src/zulip/zulip";
import { Testing } from "@spigot/core/testing";
import { Fake } from "./testing";

const { thread, message } = Testing;

type Stream = Fake.Zulip["streams"][number];
type User = Fake.Zulip["users"][number];
type Post = Fake.Zulip["messages"][number];

const S: Stream = { stream_id: 1, name: "S", web_public: true };
const T: Stream = { stream_id: 2, name: "T", web_public: true };
const P: Stream = { stream_id: 3, name: "P", web_public: false };

const N: User = { user_id: 7, full_name: "N", is_bot: false };
const B: User = { user_id: 8, full_name: "B", is_bot: true };
const X: User = { user_id: 9, full_name: "Notification Bot", is_bot: true };

const post = (id: number, stream = S, subject = "A", sender = N): Post => ({
  id,
  type: "stream",
  stream_id: stream.stream_id,
  display_recipient: stream.name,
  subject,
  sender_id: sender.user_id,
  sender_full_name: sender.full_name,
  sender_email: `user${sender.user_id}@z`,
  timestamp: id,
  content: `C${id}`,
});

const posts = (...ids: number[]) => ids.map((id) => post(id));

const auth = { email: "e@z", key: "K" };

type Same = { name: string; a: [number, string]; b: string };

const sames: Same[] = [
  { name: "a topic", a: [1, "A"], b: "1/A" },
  { name: "a resolved topic drops its mark", a: [1, "✔ A"], b: "1/A" },
  { name: "the mark only counts in front", a: [1, "A ✔ B"], b: "1/A ✔ B" },
  { name: "the mark needs its space", a: [1, "✔A"], b: "1/✔A" },
  { name: "a topic with a slash", a: [2, "a/b"], b: "2/a/b" },
];

Testing.each("Zulip.thread", sames, (it) => {
  expect(Zulip.thread(...it.a)).toBe(it.b);
});

type Configured = { name: string; config: unknown; ok: boolean };

const configs: Configured[] = [
  { name: "a site alone", config: { site: "https://z.example" }, ok: true },
  {
    name: "a site with credentials and streams",
    config: { site: "https://z.example", ...auth, streams: ["S"] },
    ok: true,
  },
  {
    name: "an email without a key",
    config: { site: "https://z.example", email: "e@z" },
    ok: false,
  },
  {
    name: "a key without an email",
    config: { site: "https://z.example", key: "K" },
    ok: false,
  },
  {
    name: "an unknown key",
    config: { site: "https://z.example", stream: "S" },
    ok: false,
  },
  {
    name: "an empty streams list",
    config: { site: "https://z.example", streams: [] },
    ok: false,
  },
  { name: "a site that is not a url", config: { site: "z" }, ok: false },
];

Testing.each("Zulip.Config", configs, (it) => {
  expect(Zulip.Config.safeParse(it.config).success).toBe(it.ok);
});

type Linked = {
  name: string;
  site?: string;
  at: Provider.Link;
  expect: string;
};

const links: Linked[] = [
  {
    name: "a thread is its topic narrow",
    at: { thread: "1/A" },
    expect: "https://z.example/#narrow/channel/1/topic/A",
  },
  {
    name: "a message is near its id in its topic",
    at: { thread: "1/A", message: 9 },
    expect: "https://z.example/#narrow/channel/1/topic/A/near/9",
  },
  {
    name: "a topic is hash-encoded the way Zulip does it",
    at: { thread: "12/a b.c (d)/e%" },
    expect:
      "https://z.example/#narrow/channel/12/topic/a.20b.2Ec.20.28d.29.2Fe.25",
  },
  {
    name: "a topic outside ascii",
    at: { thread: "1/café" },
    expect: "https://z.example/#narrow/channel/1/topic/caf.C3.A9",
  },
  {
    name: "a site with a trailing slash",
    site: "https://z.example/",
    at: { thread: "1/A" },
    expect: "https://z.example/#narrow/channel/1/topic/A",
  },
];

Testing.each("Zulip link", links, (it) => {
  expect(
    Zulip.provider().link!({ site: it.site ?? "https://z.example" }, it.at),
  ).toBe(it.expect);
});

// One run per step, all on one provider file and one index. `hits` are the
// fake's requests for that run, and `emitted` every message id emitted
// across the runs in order, so a repeat or a gap shows.
type Step = { add?: Post[]; stop?: number; hits: string[] };

type Case = {
  name: string;
  messages: Post[];
  users?: User[];
  auth?: boolean;
  streams?: string[];
  page?: number;
  steps: Step[];
  expect: {
    emitted: number[];
    anchor: number;
    kept?: number[];
    bad?: number[];
    rows?: Partial<Store.Rows>;
  };
};

const json = (anchor: number) => `json messages web-public ${anchor}`;

const cases: Case[] = [
  {
    name: "a backfill from empty reads the realm in pages until found_newest",
    messages: [post(1), post(2), post(3, T), post(4), post(5, T, "B")],
    steps: [{ hits: ["json users", json(0), json(2), json(4)] }],
    expect: { emitted: [1, 2, 3, 4, 5], anchor: 5 },
  },
  {
    name: "a backfill ends on an empty page",
    messages: posts(1, 2, 3, 4),
    steps: [{ hits: ["json users", json(0), json(2), json(4)] }],
    expect: { emitted: [1, 2, 3, 4], anchor: 4 },
  },
  {
    name: "later runs ask only for messages after the anchor",
    messages: posts(1, 2, 3),
    steps: [
      { hits: ["json users", json(0), json(2)] },
      { hits: ["json users", json(3)] },
      { add: posts(4, 5), hits: ["json users", json(3), json(5)] },
      { add: posts(6), hits: ["json users", json(5)] },
    ],
    expect: { emitted: [1, 2, 3, 4, 5, 6], anchor: 6 },
  },
  {
    name: "a run stopped part-way resumes after the last page it kept",
    messages: posts(1, 2, 3, 4, 5),
    steps: [
      { stop: 2, hits: ["json users", json(0)] },
      { stop: 2, hits: ["json users", json(2)] },
      { hits: ["json users", json(4)] },
    ],
    expect: { emitted: [1, 2, 3, 4, 5], anchor: 5 },
  },
  {
    name: "a run stopped after the user list asks for no messages",
    messages: posts(1, 2),
    steps: [
      { stop: 1, hits: ["json users"] },
      { hits: ["json users", json(0), json(2)] },
    ],
    expect: { emitted: [1, 2], anchor: 2 },
  },
  {
    name: "without credentials only web-public channels come back",
    messages: [post(1), post(2, P), post(3, T)],
    page: 10,
    steps: [{ hits: ["json users", json(0)] }],
    expect: {
      emitted: [1, 3],
      anchor: 3,
      rows: {
        containers: [
          { id: 1, name: "S" },
          { id: 2, name: "T" },
        ],
      },
    },
  },
  {
    name: "credentials use the api with every public channel",
    messages: [post(1), post(2, P), post(3, T)],
    auth: true,
    page: 10,
    steps: [{ hits: ["api/v1 users", "api/v1 messages public 0"] }],
    expect: {
      emitted: [1, 2, 3],
      anchor: 3,
      rows: {
        containers: [
          { id: 1, name: "S" },
          { id: 2, name: "T" },
          { id: 3, name: "P" },
        ],
      },
    },
  },
  {
    name: "a message becomes its row, its thread, its channel and its sender",
    messages: [{ ...post(1, T, "Q"), content: "" }, post(2, T, "Q")],
    page: 10,
    steps: [{ hits: ["json users", json(0)] }],
    expect: {
      emitted: [1, 2],
      anchor: 2,
      rows: {
        containers: [{ id: 2, name: "T" }],
        authors: [{ id: 7, name: "N", bot: 0 }],
        threads: [thread({ id: "2/Q", container: 2, title: "Q" })],
        messages: [
          message({ id: 1, thread: "2/Q", author: 7, time: 1000, text: null }),
          message({ id: 2, thread: "2/Q", author: 7, time: 2000, text: "C2" }),
        ],
      },
    },
  },
  {
    name: "the streams filter drops other channels and still moves the anchor",
    messages: [post(1), post(2, T), post(3), post(4, T)],
    streams: ["S"],
    steps: [{ hits: ["json users", json(0), json(2), json(4)] }],
    expect: {
      emitted: [1, 3],
      anchor: 4,
      kept: [1, 3],
      rows: { containers: [{ id: 1, name: "S" }] },
    },
  },
  {
    name: "a resolved topic lands in the thread of its unresolved form",
    messages: [post(1, S, "A"), post(2, S, "✔ A"), post(3, S, "✔ B")],
    page: 10,
    steps: [{ hits: ["json users", json(0)] }],
    expect: {
      emitted: [1, 2, 3],
      anchor: 3,
      rows: {
        threads: [
          thread({ id: "1/A", container: 1, title: "A" }),
          thread({ id: "1/B", container: 1, title: "✔ B" }),
        ],
        messages: [
          message({ id: 1, thread: "1/A", author: 7, time: 1000, text: "C1" }),
          message({ id: 2, thread: "1/A", author: 7, time: 2000, text: "C2" }),
          message({ id: 3, thread: "1/B", author: 7, time: 3000, text: "C3" }),
        ],
      },
    },
  },
  {
    name: "the user list wins and a sender missing from it comes from its message",
    messages: [
      { ...post(1), sender_full_name: "Old N" },
      post(2, S, "A", B),
      post(3, S, "A", X),
    ],
    users: [N, B],
    page: 10,
    steps: [{ hits: ["json users", json(0)] }],
    expect: {
      emitted: [1, 2, 3],
      anchor: 3,
      rows: {
        authors: [
          { id: 7, name: "N", bot: 0 },
          { id: 8, name: "B", bot: 1 },
          { id: 9, name: "Notification Bot", bot: 0 },
        ],
      },
    },
  },
  {
    name: "an unreadable message is kept with its reason and skipped",
    messages: [post(1), { id: 2, stream_id: 1 }, post(3)],
    steps: [{ hits: ["json users", json(0), json(2)] }],
    expect: { emitted: [1, 3], anchor: 3, kept: [1, 2, 3], bad: [2] },
  },
];

const kept = (db: Database) =>
  [...Keep.pages(db, 100)]
    .flat()
    .filter((e) => e.kind === "message")
    .map((e) => e.id);

const pick = (rows: Store.Rows, like: Partial<Store.Rows> = {}) =>
  Object.fromEntries(
    Object.keys(like).map((t) => [t, rows[t as keyof Store.Rows]]),
  );

Testing.each("Zulip run", cases, async (it) => {
  const state: Fake.Zulip = {
    streams: [S, T, P],
    users: it.users ?? [N],
    messages: [...it.messages],
    ...(it.auth ? { auth } : {}),
  };
  const fake = Fake.zulip(state);
  const provider = Zulip.provider({ page: it.page ?? 2, chunk: 2 });
  const config: Zulip.Config = {
    site: fake.url,
    ...(it.auth ? auth : {}),
    ...(it.streams === undefined ? {} : { streams: it.streams }),
  };
  const db = Provider.open(":memory:");
  const at = Testing.scope();
  const emitted: Store.Id[] = [];
  const ctx = (stop?: number): Provider.Ctx<Zulip.Config> => {
    const b = Testing.bench(provider, config, { stop });
    return {
      ...b.ctx,
      db,
      emit: (batch) => {
        Store.write(at, batch);
        emitted.push(...(batch.messages ?? []).map((m) => m.id));
        b.ctx.emit(batch);
      },
    };
  };
  const hits: string[][] = [];
  for (const step of it.steps) {
    state.messages.push(...(step.add ?? []));
    await provider.run(ctx(step.stop));
    hits.push(fake.hits.splice(0));
  }
  const rows = Testing.dump(at);
  const bad = Keep.bad(db).map((b) => b.id);
  expect({
    hits,
    emitted,
    anchor: State.get(db, "anchor"),
    kept: kept(db),
    bad,
    rows: pick(rows, it.expect.rows),
  }).toEqual({
    hits: it.steps.map((s) => s.hits),
    emitted: it.expect.emitted,
    anchor: String(it.expect.anchor),
    kept: it.expect.kept ?? it.expect.emitted,
    bad: it.expect.bad ?? [],
    rows: it.expect.rows ?? {},
  });

  Store.clear(at);
  await provider.replay!(ctx());
  expect({
    rows: Testing.dump(at),
    hits: fake.hits,
    bad: Keep.bad(db).map((b) => b.id),
  }).toEqual({ rows, hits: [], bad });
  fake.stop();
});
