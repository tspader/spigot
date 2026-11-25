import { expect } from "bun:test";
import type { Database } from "bun:sqlite";
import { Fail } from "@spigot/core/fail";
import { Groups } from "../src/groups/groups";
import { Text } from "../src/groups/text";
import { Keep } from "@spigot/core/keep";
import type { Provider } from "@spigot/core/provider";
import { State } from "@spigot/core/state";
import { Store } from "@spigot/core/store";
import { Testing } from "@spigot/core/testing";
import { Fake } from "./testing";

const { thread, message, epoch } = Testing;

const gid = "100";

const secs = (ms: number) => Math.floor((epoch + ms) / 1000);

const stamp = (ms: number) => [secs(ms), ((epoch + ms) % 1000) * 1_000_000];

// A topic and a message as Groups gives them, `at` in ms after the epoch.
const record = (id: string, at: number, subject: string | null = "S") => [
  gid,
  id,
  subject,
  "snippet",
  stamp(at),
  [secs(at)],
  1,
  false,
  false,
  [[["N"]], 1],
  1,
  false,
  2,
  [[0], 0, [2], [0]],
  null,
  gid,
  "",
];

const person = (name: string, account?: string) =>
  account === undefined ? [name] : [name, "//avatar", null, account];

type Post = { sender?: unknown[] | null; pieces?: [number, string][] };

const post = (id: string, at: number, o: Post = {}) => [
  [
    [
      gid,
      id,
      [
        o.sender === undefined ? person("N", "7") : o.sender,
        [person("g", gid)],
      ],
      false,
      null,
      "Re: S",
      "snippet",
      stamp(at),
      [secs(at)],
      2,
      gid,
      "",
    ],
    [
      2,
      (o.pieces ?? [[1, `<div>${id}</div>`]]).map(([kind, html]) => [
        kind,
        [null, html],
      ]),
    ],
  ],
  [gid, id, false, false, 0],
];

// A topic last active at `at` seconds, its messages a second apart up to it.
const topic = (id: string, at: number, ids: string[]) => ({
  record: record(id, at * 1000),
  messages: ids.map((m, i) => post(m, (at - ids.length + 1 + i) * 1000)),
});

type Plain = { name: string; html: string; expect: string };

const plains: Plain[] = [
  {
    name: "each div is a line and an empty one a blank line",
    html: '<div dir="ltr">A<div>B</div><div><br></div><div>C</div></div>',
    expect: "A\nB\n\nC",
  },
  {
    name: "paragraphs stand apart",
    html: "<p>A</p><p>B</p>",
    expect: "A\n\nB",
  },
  { name: "a br ends a line", html: "A<br>B<br/>C", expect: "A\nB\nC" },
  {
    name: "whitespace collapses as a browser would",
    html: "A\r\n   B\t<span> C</span>",
    expect: "A B C",
  },
  {
    name: "pre keeps its lines and indentation",
    html: '<pre style="font-family:monospace">x<br>  y\n  z</pre>',
    expect: "x\n  y\n  z",
  },
  {
    name: "white-space pre keeps lines outside pre too",
    html: '<span style="white-space:pre-wrap">a\n b</span>',
    expect: "a\n b",
  },
  {
    name: "blockquotes nest as quotes",
    html: "A<blockquote>B<blockquote>C</blockquote>D</blockquote>E",
    expect: "A\n> B\n> > C\n> D\nE",
  },
  {
    name: "a blank line inside a quote stays quoted",
    html: "<blockquote>A<br><br>B</blockquote>",
    expect: "> A\n>\n> B",
  },
  {
    name: "a link keeps its address after its text",
    html: '<a href="https://x.y/1?a=1&amp;b=2" target="_blank">View</a>',
    expect: "View (https://x.y/1?a=1&b=2)",
  },
  {
    name: "a link whose text is its address is said once",
    html: '<a href="https://x.y/1">https://x.y/1</a>',
    expect: "https://x.y/1",
  },
  {
    name: "a link whose text is its address without the scheme is said once",
    html: '<a href="http://x.y/">x.y</a>',
    expect: "x.y",
  },
  {
    name: "a masked address has no href to add",
    html: '&lt;<a href data-email-masked rel="nofollow">ulf...@google.com</a>&gt;',
    expect: "<ulf...@google.com>",
  },
  {
    name: "entities are decoded",
    html: "&#39;A&#39; &amp; B&nbsp;C",
    expect: "'A' & B C",
  },
  {
    name: "list items",
    html: "<ul><li>A</li><li>B</li></ul>",
    expect: "- A\n- B",
  },
  {
    name: "style and comments are dropped",
    html: "<style>p { color: red }</style><!-- x -->A",
    expect: "A",
  },
  {
    name: "runs of blank lines collapse to one",
    html: "A<br><br><br><br>B",
    expect: "A\n\nB",
  },
  {
    name: "a tag closed past an open quote closes the quote",
    html: "<div><blockquote>A</div>B",
    expect: "> A\nB",
  },
  { name: "a stray close is ignored", html: "A</span>B", expect: "AB" },
  { name: "nothing", html: "<div><br></div>", expect: "" },
];

Testing.each("Groups Text.plain", plains, (it) => {
  expect(Text.plain(it.html)).toBe(it.expect);
});

type Read = {
  name: string;
  entries: Keep.Entry[];
  expect: { rows: Partial<Store.Rows>; bad?: [string, Store.Id][] };
};

const said = (body: Post, at = 5000) => ({
  kind: "message",
  id: "A/m",
  body: { topic: "A", message: post("m", at, body) },
});

const reads: Read[] = [
  {
    name: "a topic becomes a thread under its subject",
    entries: [{ kind: "topic", id: "A", body: record("A", 5000, "Subject") }],
    expect: { rows: { threads: [thread({ id: "A", title: "Subject" })] } },
  },
  {
    name: "a topic without a subject has no title",
    entries: [{ kind: "topic", id: "A", body: record("A", 5000, "") }],
    expect: { rows: { threads: [thread({ id: "A" })] } },
  },
  {
    name: "a message becomes a message in its topic, by its sender's account",
    entries: [said({})],
    expect: {
      rows: {
        authors: [{ id: "7", name: "N", bot: 0 }],
        messages: [
          message({
            id: "A/m",
            thread: "A",
            author: "7",
            time: epoch + 5000,
            text: "m",
          }),
        ],
      },
    },
  },
  {
    name: "a message's time keeps its milliseconds",
    entries: [said({}, 5250)],
    expect: {
      rows: {
        messages: [
          message({
            id: "A/m",
            thread: "A",
            author: "7",
            time: epoch + 5250,
            text: "m",
          }),
        ],
      },
    },
  },
  {
    name: "a sender with only a name goes by the name",
    entries: [said({ sender: person("Bot (Gerrit)") })],
    expect: {
      rows: {
        authors: [{ id: "Bot (Gerrit)", name: "Bot (Gerrit)", bot: 0 }],
      },
    },
  },
  {
    name: "a message without a sender has no author",
    entries: [said({ sender: null })],
    expect: {
      rows: {
        authors: [],
        messages: [
          message({ id: "A/m", thread: "A", time: epoch + 5000, text: "m" }),
        ],
      },
    },
  },
  {
    name: "a deleted message keeps its place with no author and no text",
    entries: [said({ sender: [], pieces: [[1, ""]] })],
    expect: {
      rows: {
        authors: [],
        messages: [message({ id: "A/m", thread: "A", time: epoch + 5000 })],
      },
    },
  },
  {
    name: "what Groups shows is kept and the tail it folds away is not",
    entries: [
      said({
        pieces: [
          [1, "<div>mine</div>"],
          [2, "<div>&gt; theirs</div>"],
          [1, "<div>more</div>"],
          [3, "<blockquote>tail</blockquote>"],
        ],
      }),
    ],
    expect: {
      rows: {
        messages: [
          message({
            id: "A/m",
            thread: "A",
            author: "7",
            time: epoch + 5000,
            text: "mine\n> theirs\nmore",
          }),
        ],
      },
    },
  },
  {
    name: "a message that is all tail keeps it",
    entries: [said({ pieces: [[3, "<blockquote>forwarded</blockquote>"]] })],
    expect: {
      rows: {
        messages: [
          message({
            id: "A/m",
            thread: "A",
            author: "7",
            time: epoch + 5000,
            text: "> forwarded",
          }),
        ],
      },
    },
  },
  {
    name: "an empty body is no text",
    entries: [said({ pieces: [] })],
    expect: {
      rows: {
        messages: [
          message({ id: "A/m", thread: "A", author: "7", time: epoch + 5000 }),
        ],
      },
    },
  },
  {
    name: "an unreadable entry is set aside",
    entries: [
      { kind: "message", id: "A/x", body: { topic: "A", message: [[["x"]]] } },
      { kind: "topic", id: "A", body: record("A", 5000) },
    ],
    expect: {
      rows: { threads: [thread({ id: "A", title: "S" })], messages: [] },
      bad: [["message", "A/x"]],
    },
  },
  {
    name: "an unknown kind is set aside",
    entries: [{ kind: "label", id: 1, body: {} }],
    expect: { rows: {}, bad: [["label", 1]] },
  },
];

Testing.each("Groups.read", reads, (it) => {
  const { batch, bad } = Keep.read(Groups.readers, it.entries);
  for (const table of Object.keys(it.expect.rows) as (keyof Store.Rows)[])
    expect(batch[table]).toEqual(it.expect.rows[table]!);
  expect(bad.map((b) => [b.kind, b.id])).toEqual(it.expect.bad ?? []);
});

const sizes = { page: 2, messages: 2, chunk: 10 };

const config = (site: string): Groups.Config => ({ group: "g", site });

// Another run over the bench's index and file, as a later sync would make
// it, stopped once it has emitted `stop` topics.
function again(
  b: Testing.Bench<Groups.Config>,
  provider: Provider.Provider<Groups.Config>,
  stop?: number,
): Provider.Ctx<Groups.Config> {
  const halt = new AbortController();
  const d = { ...Testing.deps(), signal: halt.signal };
  const state = { emitted: 0 };
  return {
    ...b.ctx,
    emit: (batch) => {
      b.ctx.emit(batch);
      state.emitted += 1;
      if (state.emitted === stop) halt.abort();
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

const mark = (db: Database) => {
  const text = State.get(db, "mark");
  return text === null ? null : (JSON.parse(text) as number);
};

type Walk = {
  name: string;
  runs: { server: Fake.Groups["topics"]; stop?: number }[];
  expect: {
    hits: string[][];
    kept: Record<string, Store.Id[]>;
    mark: number | null;
  };
};

const three = [
  topic("C", 30, ["c1"]),
  topic("B", 20, ["b1"]),
  topic("A", 10, ["a1"]),
];

const walks: Walk[] = [
  {
    name: "a first run walks every page from the newest topic down, fetching each",
    runs: [{ server: three }],
    expect: {
      hits: [
        ["topics -", "thread C -", "thread B -", "topics 2", "thread A -"],
      ],
      kept: { message: ["A/a1", "B/b1", "C/c1"], topic: ["A", "B", "C"] },
      mark: 30,
    },
  },
  {
    name: "messages past the first page are followed to their end",
    runs: [{ server: [topic("A", 10, ["a1", "a2", "a3", "a4", "a5"])] }],
    expect: {
      hits: [["topics -", "thread A -", "thread A 2", "thread A 4"]],
      kept: {
        message: ["A/a1", "A/a2", "A/a3", "A/a4", "A/a5"],
        topic: ["A"],
      },
      mark: 10,
    },
  },
  {
    name: "a later run with nothing new reads one page",
    runs: [{ server: three }, { server: three }],
    expect: {
      hits: [
        ["topics -", "thread C -", "thread B -", "topics 2", "thread A -"],
        ["topics -"],
      ],
      kept: { message: ["A/a1", "B/b1", "C/c1"], topic: ["A", "B", "C"] },
      mark: 30,
    },
  },
  {
    name: "a topic with new activity comes again with its new messages, and only it",
    runs: [
      { server: three },
      {
        server: [
          topic("A", 40, ["a1", "a2"]),
          topic("C", 30, ["c1"]),
          topic("B", 20, ["b1"]),
        ],
      },
    ],
    expect: {
      hits: [
        ["topics -", "thread C -", "thread B -", "topics 2", "thread A -"],
        ["topics -", "thread A -"],
      ],
      kept: {
        message: ["A/a1", "A/a2", "B/b1", "C/c1"],
        topic: ["A", "B", "C"],
      },
      mark: 40,
    },
  },
  {
    name: "the walk goes on past a page newer than the mark",
    runs: [
      {
        server: [
          topic("D", 40, ["d1"]),
          topic("C", 30, ["c1"]),
          topic("B", 20, ["b1"]),
          topic("A", 10, ["a1"]),
        ],
      },
      {
        server: [
          topic("B", 60, ["b1", "b2"]),
          topic("A", 50, ["a1", "a2"]),
          topic("D", 40, ["d1"]),
          topic("C", 30, ["c1"]),
        ],
      },
    ],
    expect: {
      hits: [
        [
          "topics -",
          "thread D -",
          "thread C -",
          "topics 2",
          "thread B -",
          "thread A -",
        ],
        ["topics -", "thread B -", "thread A -", "topics 2"],
      ],
      kept: {
        message: ["A/a1", "A/a2", "B/b1", "B/b2", "C/c1", "D/d1"],
        topic: ["A", "B", "C", "D"],
      },
      mark: 60,
    },
  },
  {
    name: "a stopped run sets no mark, and the next walks from the top past what it fetched",
    runs: [{ server: three, stop: 1 }, { server: three }],
    expect: {
      hits: [
        ["topics -", "thread C -"],
        ["topics -", "thread B -", "topics 2", "thread A -"],
      ],
      kept: { message: ["A/a1", "B/b1", "C/c1"], topic: ["A", "B", "C"] },
      mark: 30,
    },
  },
  {
    name: "an empty group sets no mark",
    runs: [{ server: [] }],
    expect: { hits: [["topics -"]], kept: {}, mark: null },
  },
];

Testing.each("Groups walk", walks, async (it) => {
  const state: Fake.Groups = { group: "g", topics: [] };
  const fake = Fake.groups(state);
  const provider = Groups.provider(sizes);
  const b = Testing.bench(provider, config(fake.url));
  const runs = async () => {
    const hits: string[][] = [];
    for (const run of it.runs) {
      state.topics = structuredClone(run.server);
      fake.hits.length = 0;
      await provider.run(again(b, provider, run.stop));
      hits.push([...fake.hits]);
    }
    return hits;
  };
  const hits = await runs().finally(fake.stop);
  const at = mark(b.ctx.db);
  expect({
    hits,
    kept: kept(b.ctx.db),
    mark: at === null ? null : (at - epoch) / 1000,
  }).toEqual(it.expect);
});

type Refusal = { name: string; server: Fake.Groups; expect: string };

const refusals: Refusal[] = [
  {
    name: "a refused procedure fails the run with its status",
    server: { group: "g", topics: three, refused: true },
    expect: "returned something unexpected: Dq0xse was refused with status [3]",
  },
  {
    name: "a group the server does not hold is refused",
    server: { group: "other", topics: three },
    expect: "returned something unexpected: Dq0xse was refused with status [3]",
  },
];

Testing.each("Groups refusals", refusals, async (it) => {
  const fake = Fake.groups(it.server);
  const provider = Groups.provider(sizes);
  const b = Testing.bench(provider, config(fake.url));
  const { error } = await Testing.outcome(
    () => provider.run(again(b, provider)),
    Fail.Error,
  ).finally(fake.stop);
  expect(error?.message.split(" ").slice(2).join(" ")).toBe(it.expect);
  expect(mark(b.ctx.db)).toBeNull();
});

Testing.each(
  "Groups replay",
  [{ name: "replay rebuilds the rows from what was kept, fetching nothing" }],
  async () => {
    const fake = Fake.groups({ group: "g", topics: three });
    const provider = Groups.provider(sizes);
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
    expect(Testing.ids(b.at, "messages")).toEqual(["A/a1", "B/b1", "C/c1"]);
  },
);

type Configured = { name: string; config: unknown; ok: boolean };

const configs: Configured[] = [
  { name: "a group alone", config: { group: "bazel-dev" }, ok: true },
  {
    name: "a group on another site",
    config: { group: "g", site: "http://localhost:1" },
    ok: true,
  },
  { name: "a group is needed", config: {}, ok: false },
  { name: "an address is not a group", config: { group: "g@x.y" }, ok: false },
  { name: "a path is not a group", config: { group: "g/c" }, ok: false },
  { name: "an unknown key", config: { group: "g", repo: "o/r" }, ok: false },
];

Testing.each("Groups.Config", configs, (it) => {
  expect(Groups.Config.safeParse(it.config).success).toBe(it.ok);
});

type Link = { name: string; site?: string; at: Provider.Link; expect: string };

const links: Link[] = [
  {
    name: "a topic",
    at: { thread: "A" },
    expect: "https://groups.google.com/g/g/c/A",
  },
  {
    name: "a message",
    at: { thread: "A", message: "A/m-1_x" },
    expect: "https://groups.google.com/g/g/c/A/m/m-1_x",
  },
  {
    name: "a site with a trailing slash",
    site: "https://groups.google.com/",
    at: { thread: "A" },
    expect: "https://groups.google.com/g/g/c/A",
  },
];

Testing.each("Groups link", links, (it) => {
  expect(
    Groups.provider().link!(
      config(it.site ?? "https://groups.google.com"),
      it.at,
    ),
  ).toBe(it.expect);
});
