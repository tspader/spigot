import { expect } from "bun:test";
import type { Database } from "bun:sqlite";
import { Issue } from "../src/github/issue/issue";
import { Keep } from "@spigot/core/keep";
import type { Provider } from "@spigot/core/provider";
import type { Run } from "@spigot/core/run";
import { Store } from "@spigot/core/store";
import { Testing } from "@spigot/core/testing";
import { Fake } from "./testing";

const { thread, message, epoch } = Testing;

const at = (secs: number) =>
  new Date(epoch + secs * 1000).toISOString().replace(".000Z", "Z");

const user = { id: 7, login: "N", type: "User" };

const issue = (number: number, extra = {}) => ({
  number,
  title: "T",
  body: "B",
  user,
  created_at: at(0),
  updated_at: at(0),
  state: "open",
  labels: [],
  reactions: { total_count: 0 },
  ...extra,
});

const comment = (id: number, extra = {}) => ({
  id,
  issue_url: "https://api.github.com/repos/o/r/issues/3",
  body: "C",
  user,
  created_at: at(0),
  updated_at: at(0),
  ...extra,
});

const config = (api: string): Issue.Config => ({ repo: "o/r", api });

// Another run over the bench's index and file, as a later sync would make it,
// stopped once it has emitted `stop` pages, or failing to write page `fail`.
function again(
  b: Testing.Bench<Issue.Config>,
  provider: Provider.Provider<Issue.Config>,
  o: { d?: Run.Deps; stop?: number; fail?: number } = {},
): Provider.Ctx<Issue.Config> {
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
    name: "an issue becomes a thread and its author",
    entries: [{ kind: "issue", id: 3, body: issue(3) }],
    expect: {
      rows: {
        authors: [{ id: 7, name: "N", bot: 0 }],
        threads: [
          thread({ id: 3, author: 7, time: epoch, title: "T", text: "B" }),
        ],
      },
    },
  },
  {
    name: "a pull request is a thread too",
    entries: [
      {
        kind: "issue",
        id: 3,
        body: issue(3, { state: "closed", pull_request: {} }),
      },
    ],
    expect: {
      rows: {
        threads: [
          thread({ id: 3, author: 7, time: epoch, title: "T", text: "B" }),
        ],
      },
    },
  },
  {
    name: "a comment becomes a message in its issue's thread",
    entries: [{ kind: "comment", id: 10, body: comment(10) }],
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
    name: "a bot account is a bot",
    entries: [
      {
        kind: "comment",
        id: 10,
        body: comment(10, { user: { ...user, type: "Bot" } }),
      },
    ],
    expect: { rows: { authors: [{ id: 7, name: "N", bot: 1 }] } },
  },
  {
    name: "a deleted account leaves no author",
    entries: [{ kind: "comment", id: 10, body: comment(10, { user: null }) }],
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
      { kind: "comment", id: 10, body: comment(10, { body: null }) },
      { kind: "issue", id: 3, body: issue(3, { body: "" }) },
    ],
    expect: {
      rows: {
        threads: [thread({ id: 3, author: 7, time: epoch, title: "T" })],
        messages: [message({ id: 10, thread: 3, author: 7, time: epoch })],
      },
    },
  },
  {
    name: "an unreadable entry is set aside",
    entries: [
      { kind: "issue", id: 3, body: { number: 3 } },
      { kind: "comment", id: 10, body: comment(10) },
    ],
    expect: {
      rows: {
        threads: [],
        messages: [
          message({ id: 10, thread: 3, author: 7, time: epoch, text: "C" }),
        ],
      },
      bad: [["issue", 3]],
    },
  },
  {
    name: "an unknown kind is set aside",
    entries: [{ kind: "label", id: 1, body: {} }],
    expect: { rows: {}, bad: [["label", 1]] },
  },
];

Testing.each("Issue.read", reads, (it) => {
  const { batch, bad } = Keep.read(Issue.readers, it.entries);
  for (const table of Object.keys(it.expect.rows) as (keyof Store.Rows)[])
    expect(batch[table]).toEqual(it.expect.rows[table]!);
  expect(bad.map((b) => [b.kind, b.id])).toEqual(it.expect.bad ?? []);
});

type Tail = {
  name: string;
  page?: number;
  runs: { server: Fake.Github; stop?: number; fail?: number }[];
  expect: { hits: string[][]; kept: Record<string, Store.Id[]> };
};

const edited = (number: number, secs: number) =>
  issue(number, { updated_at: at(secs) });

const shown = (number: number, secs: number, key: number) =>
  issue(number, { updated_at: at(secs), key: at(key) });

const noted = (id: number, secs: number) =>
  comment(id, { updated_at: at(secs) });

const three: Fake.Github = {
  issues: [edited(1, 1), edited(2, 2), edited(3, 3)],
  comments: [noted(10, 4), noted(11, 5), noted(12, 6)],
};

const leading: Fake.Github = {
  issues: [edited(1, 1), shown(2, 9, 2), edited(3, 3), edited(4, 4)],
  comments: [],
};

const tails: Tail[] = [
  {
    name: "issues, then comments, from the start",
    runs: [{ server: { issues: [edited(1, 1)], comments: [noted(10, 2)] } }],
    expect: {
      hits: [["issues - 1", "comments - 1"]],
      kept: { comment: [10], issue: [1] },
    },
  },
  {
    name: "a full page jumps to its newest update once its last row comes back",
    page: 2,
    runs: [{ server: three }],
    expect: {
      hits: [
        [
          "issues - 1",
          `issues ${at(2)} 1`,
          `issues ${at(3)} 1`,
          "comments - 1",
          `comments ${at(5)} 1`,
          `comments ${at(6)} 1`,
        ],
      ],
      kept: { comment: [10, 11, 12], issue: [1, 2, 3] },
    },
  },
  {
    name: "a full page inside one instant turns the page instead",
    page: 2,
    runs: [
      {
        server: {
          issues: [edited(1, 1), edited(2, 1), edited(3, 1)],
          comments: [],
        },
      },
    ],
    expect: {
      hits: [
        [
          "issues - 1",
          `issues ${at(1)} 1`,
          `issues ${at(1)} 2`,
          "comments - 1",
        ],
      ],
      kept: { issue: [1, 2, 3] },
    },
  },
  {
    name: "a row shown older than the cursor turns the page instead of moving it back",
    page: 2,
    runs: [
      {
        server: {
          issues: [
            edited(1, 1),
            edited(2, 2),
            shown(3, 0, 3),
            edited(4, 4),
            edited(5, 5),
          ],
          comments: [],
        },
      },
    ],
    expect: {
      hits: [
        [
          "issues - 1",
          `issues ${at(2)} 1`,
          `issues ${at(2)} 2`,
          `issues ${at(5)} 1`,
          "comments - 1",
        ],
      ],
      kept: { issue: [1, 2, 3, 4, 5] },
    },
  },
  {
    name: "a jump whose last row does not come back turns the page instead",
    page: 2,
    runs: [{ server: leading }],
    expect: {
      hits: [
        [
          "issues - 1",
          `issues ${at(9)} 1`,
          "issues - 2",
          `issues ${at(4)} 1`,
          "comments - 1",
        ],
      ],
      kept: { issue: [1, 2, 3, 4] },
    },
  },
  {
    name: "a jump that brings other rows but not its last one turns the page instead",
    page: 2,
    runs: [
      {
        server: {
          issues: [edited(1, 1), shown(2, 9, 2), edited(3, 3), edited(4, 9)],
          comments: [],
        },
      },
    ],
    expect: {
      hits: [
        [
          "issues - 1",
          `issues ${at(9)} 1`,
          "issues - 2",
          `issues ${at(9)} 1`,
          "comments - 1",
        ],
      ],
      kept: { issue: [1, 2, 3, 4] },
    },
  },
  {
    name: "a later run resumes from each endpoint's cursor",
    runs: [
      { server: { issues: [edited(1, 1)], comments: [noted(10, 2)] } },
      {
        server: {
          issues: [edited(1, 1), edited(2, 3)],
          comments: [noted(10, 2), noted(11, 4)],
        },
      },
    ],
    expect: {
      hits: [
        ["issues - 1", "comments - 1"],
        [`issues ${at(1)} 1`, `comments ${at(2)} 1`],
      ],
      kept: { comment: [10, 11], issue: [1, 2] },
    },
  },
  {
    name: "a run stopped part-way resumes from its cursor without a request repeated",
    page: 2,
    runs: [{ server: three, stop: 1 }, { server: three }],
    expect: {
      hits: [
        ["issues - 1"],
        [
          `issues ${at(2)} 1`,
          `issues ${at(3)} 1`,
          "comments - 1",
          `comments ${at(5)} 1`,
          `comments ${at(6)} 1`,
        ],
      ],
      kept: { comment: [10, 11, 12], issue: [1, 2, 3] },
    },
  },
  {
    name: "a run stopped inside the comments resumes inside them",
    page: 2,
    runs: [{ server: three, stop: 4 }, { server: three }],
    expect: {
      hits: [
        [
          "issues - 1",
          `issues ${at(2)} 1`,
          `issues ${at(3)} 1`,
          "comments - 1",
        ],
        [`issues ${at(3)} 1`, `comments ${at(5)} 1`, `comments ${at(6)} 1`],
      ],
      kept: { comment: [10, 11, 12], issue: [1, 2, 3] },
    },
  },
  {
    name: "a jump left by a stopped run is checked when the next run resumes",
    page: 2,
    runs: [{ server: leading, stop: 1 }, { server: leading }],
    expect: {
      hits: [
        ["issues - 1"],
        [
          `issues ${at(9)} 1`,
          "issues - 2",
          `issues ${at(4)} 1`,
          "comments - 1",
        ],
      ],
      kept: { issue: [1, 2, 3, 4] },
    },
  },
  {
    name: "a page that never reached the index is fetched again by the next run",
    page: 2,
    runs: [{ server: three, fail: 2 }, { server: three }],
    expect: {
      hits: [
        ["issues - 1", `issues ${at(2)} 1`],
        [
          `issues ${at(2)} 1`,
          `issues ${at(3)} 1`,
          "comments - 1",
          `comments ${at(5)} 1`,
          `comments ${at(6)} 1`,
        ],
      ],
      kept: { comment: [10, 11, 12], issue: [1, 2, 3] },
    },
  },
];

Testing.each("Issue paging", tails, async (it) => {
  const state: Fake.Github = { issues: [], comments: [] };
  const fake = Fake.github(state);
  const provider = Issue.provider({ page: it.page ?? 10, chunk: 10 });
  const b = Testing.bench(provider, config(fake.url));
  const runs = async () => {
    const hits: string[][] = [];
    for (const run of it.runs) {
      Object.assign(state, structuredClone(run.server));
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

type Metered = {
  name: string;
  issues: number;
  quota: { limit: number; remaining: number; reset: number };
  stop?: number;
  expect: {
    hits: number;
    repeated: number;
    low: number;
    issues: number;
    resumed: number;
  };
};

const hour = 3_600_000;
const fresh = { limit: 10, remaining: 10, reset: epoch + hour };

const metered: Metered[] = [
  {
    name: "requests stop at the reserve and go on after the reset with nothing missed or repeated",
    issues: 12,
    quota: fresh,
    expect: { hits: 13, repeated: 0, low: 2, issues: 12, resumed: 8 },
  },
  {
    name: "a reset that comes soon is waited for the same way",
    issues: 12,
    quota: { ...fresh, reset: epoch + 30_000 },
    expect: { hits: 13, repeated: 0, low: 2, issues: 12, resumed: 8 },
  },
  {
    name: "a quota with room is not held",
    issues: 12,
    quota: { ...fresh, limit: 5000, remaining: 5000 },
    expect: { hits: 13, repeated: 0, low: 4987, issues: 12, resumed: -1 },
  },
  {
    name: "a refused request is waited out and sent once more",
    issues: 12,
    quota: { ...fresh, remaining: 0 },
    expect: { hits: 14, repeated: 1, low: 0, issues: 12, resumed: 1 },
  },
  {
    name: "a run stopped at the reserve resumes after the reset from its cursor",
    issues: 12,
    quota: fresh,
    stop: 8,
    expect: { hits: 13, repeated: 0, low: 2, issues: 12, resumed: 8 },
  },
];

Testing.each("Issue under a quota", metered, async (it) => {
  const d = Testing.deps();
  const meter = Fake.meter(d.clock, it.quota);
  const fake = Fake.github(
    {
      issues: Array.from({ length: it.issues }, (_, i) => edited(i + 1, i + 1)),
      comments: [],
    },
    meter,
  );
  const provider = Issue.provider({ page: 2, chunk: 10 });
  const b = Testing.bench(provider, config(fake.url));
  const runs = async () => {
    await provider.run(again(b, provider, { d, stop: it.stop }));
    if (it.stop !== undefined) await provider.run(again(b, provider, { d }));
  };
  await runs().finally(fake.stop);
  const gaps = meter.times.slice(1).map((time, i) => time - meter.times[i]!);
  expect({
    hits: fake.hits.length,
    repeated: fake.hits.length - new Set(fake.hits).size,
    low: meter.low,
    issues: Testing.ids(b.at, "threads").length,
    resumed: meter.times.findIndex((time) => time >= it.quota.reset),
    paced: gaps.every((gap) => gap >= 1000),
  }).toEqual({ ...it.expect, paced: true });
});

type Kept = {
  name: string;
  runs: Fake.Github[];
  replay?: boolean;
  expect: {
    threads: [Store.Id, string | null][];
    messages: Store.Id[];
    kept: [Store.Id, string][];
    bad: [string, Store.Id][];
  };
};

const titled = (number: number, secs: number, title: string) =>
  issue(number, { updated_at: at(secs), title });

const broken = (number: number, secs: number) =>
  issue(number, { updated_at: at(secs), created_at: "yesterday" });

const kepts: Kept[] = [
  {
    name: "a re-sent issue is ignored by the index and replaces the kept payload",
    runs: [
      { issues: [titled(1, 1, "A")], comments: [] },
      { issues: [titled(1, 2, "B")], comments: [] },
    ],
    expect: {
      threads: [[1, "A"]],
      messages: [],
      kept: [[1, "B"]],
      bad: [],
    },
  },
  {
    name: "replay rebuilds the rows from the latest payloads",
    runs: [
      { issues: [titled(1, 1, "A"), titled(2, 2, "C")], comments: [] },
      {
        issues: [titled(1, 3, "B"), titled(2, 2, "C")],
        comments: [noted(10, 4)],
      },
    ],
    replay: true,
    expect: {
      threads: [
        [1, "B"],
        [2, "C"],
      ],
      messages: [10],
      kept: [
        [1, "B"],
        [2, "C"],
      ],
      bad: [],
    },
  },
  {
    name: "an unreadable issue is set aside and the cursor moves past it",
    runs: [
      { issues: [edited(1, 1), broken(2, 2), edited(3, 3)], comments: [] },
      {
        issues: [edited(1, 1), broken(2, 2), edited(3, 3), edited(4, 4)],
        comments: [],
      },
    ],
    expect: {
      threads: [
        [1, "T"],
        [3, "T"],
        [4, "T"],
      ],
      messages: [],
      kept: [
        [1, "T"],
        [2, "T"],
        [3, "T"],
        [4, "T"],
      ],
      bad: [["issue", 2]],
    },
  },
  {
    name: "an unreadable issue sent again readable joins the index and leaves the bad list",
    runs: [
      { issues: [edited(1, 1), broken(2, 2)], comments: [] },
      { issues: [edited(1, 1), titled(2, 3, "U")], comments: [] },
    ],
    expect: {
      threads: [
        [1, "T"],
        [2, "U"],
      ],
      messages: [],
      kept: [
        [1, "T"],
        [2, "U"],
      ],
      bad: [],
    },
  },
  {
    name: "replay keeps an unreadable entry set aside",
    runs: [
      { issues: [edited(1, 1), broken(2, 2), edited(3, 3)], comments: [] },
    ],
    replay: true,
    expect: {
      threads: [
        [1, "T"],
        [3, "T"],
      ],
      messages: [],
      kept: [
        [1, "T"],
        [2, "T"],
        [3, "T"],
      ],
      bad: [["issue", 2]],
    },
  },
];

Testing.each("Issue keeping", kepts, async (it) => {
  const state: Fake.Github = { issues: [], comments: [] };
  const fake = Fake.github(state);
  const provider = Issue.provider({ page: 2, chunk: 2 });
  const b = Testing.bench(provider, config(fake.url));
  const runs = async () => {
    for (const server of it.runs) {
      Object.assign(state, structuredClone(server));
      await provider.run(again(b, provider));
    }
    const sent = fake.hits.length;
    if (it.replay === true) {
      Store.clear(b.at);
      await provider.replay!(again(b, provider));
    }
    return fake.hits.length - sent;
  };
  const replayed = await runs().finally(fake.stop);
  expect({
    threads: Testing.dump(b.at).threads.map((t) => [t.id, t.title]),
    messages: Testing.ids(b.at, "messages"),
    kept: [...Keep.pages(b.ctx.db, 100)]
      .flat()
      .filter((entry) => entry.kind === "issue")
      .map((entry) => [entry.id, (entry.body as { title: string }).title]),
    bad: Keep.bad(b.ctx.db).map((bad) => [bad.kind, bad.id]),
    replayed,
  }).toEqual({ ...it.expect, replayed: 0 });
});

type Link = { name: string; at: Provider.Link; expect: string };

const links: Link[] = [
  {
    name: "an issue",
    at: { thread: 3 },
    expect: "https://github.com/o/r/issues/3",
  },
  {
    name: "a comment",
    at: { thread: 3, message: 10 },
    expect: "https://github.com/o/r/issues/3#issuecomment-10",
  },
];

Testing.each("Issue link", links, (it) => {
  expect(Issue.provider().link!(config("http://g"), it.at)).toBe(it.expect);
});
