import { expect } from "bun:test";
import { Engine } from "../src/engine";
import { Github } from "../src/github/github";
import type { Raw } from "../src/raw";
import type { Store } from "../src/store";
import { Testing } from "./testing";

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

const config = (api: string): Github.Config => ({
  kind: "github",
  repo: "o/r",
  api,
});

const facts = (extra = {}) =>
  JSON.stringify({ state: "open", pull: false, labels: [], ...extra });

type Normal = {
  name: string;
  entries: Raw.Entry[];
  expect: { rows: Partial<Store.Rows>; bad?: [string, number][] };
};

const normals: Normal[] = [
  {
    name: "an issue becomes a thread and its author",
    entries: [{ kind: "issue", id: 3, body: issue(3) }],
    expect: {
      rows: {
        authors: [{ id: 7, name: "N", bot: 0 }],
        threads: [
          thread({
            id: 3,
            author: 7,
            time: epoch,
            title: "T",
            text: "B",
            score: 0,
            extra: facts(),
          }),
        ],
      },
    },
  },
  {
    name: "state, labels, and being a pull request are kept as facts",
    entries: [
      {
        kind: "issue",
        id: 3,
        body: issue(3, {
          state: "closed",
          pull_request: {},
          labels: [{ name: "L" }],
        }),
      },
    ],
    expect: {
      rows: {
        threads: [
          thread({
            id: 3,
            author: 7,
            time: epoch,
            title: "T",
            text: "B",
            score: 0,
            extra: facts({ state: "closed", pull: true, labels: ["L"] }),
          }),
        ],
      },
    },
  },
  {
    name: "reactions are the score",
    entries: [
      {
        kind: "issue",
        id: 3,
        body: issue(3, { reactions: { total_count: 4 } }),
      },
    ],
    expect: {
      rows: {
        threads: [
          thread({
            id: 3,
            author: 7,
            time: epoch,
            title: "T",
            text: "B",
            score: 4,
            extra: facts(),
          }),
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
    entries: [{ kind: "comment", id: 10, body: comment(10, { body: null }) }],
    expect: {
      rows: {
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
];

Testing.each("Github normalize", normals, (it) => {
  const { rows, bad } = Github.source(config("http://g")).normalize(
    Testing.scope(),
    it.entries,
  );
  for (const table of Object.keys(it.expect.rows) as (keyof Store.Rows)[])
    expect(rows[table]).toEqual(it.expect.rows[table]!);
  expect(bad.map((b) => [b.kind, b.id])).toEqual(it.expect.bad ?? []);
});

type Tail = {
  name: string;
  before?: Testing.Github;
  server: Testing.Github;
  page?: number;
  expect: { hits: string[]; fetched: Record<string, number[]> };
};

const edited = (number: number, secs: number) =>
  issue(number, { updated_at: at(secs) });

const shown = (number: number, secs: number, key: number) =>
  issue(number, { updated_at: at(secs), key: at(key) });

const tails: Tail[] = [
  {
    name: "issues, then comments, from the start",
    server: {
      issues: [edited(1, 1)],
      comments: [comment(10, { updated_at: at(2) })],
    },
    expect: {
      hits: ["issues - 1", "comments - 1"],
      fetched: { issue: [1], comment: [10] },
    },
  },
  {
    name: "a full page asks again from its last update",
    page: 2,
    server: {
      issues: [edited(1, 1), edited(2, 2), edited(3, 3)],
      comments: [],
    },
    expect: {
      hits: [
        "issues - 1",
        `issues ${at(2)} 1`,
        `issues ${at(3)} 1`,
        "comments - 1",
      ],
      fetched: { issue: [1, 2, 3] },
    },
  },
  {
    name: "a full page inside one instant turns the page instead",
    page: 2,
    server: {
      issues: [edited(1, 1), edited(2, 1), edited(3, 1)],
      comments: [],
    },
    expect: {
      hits: [
        "issues - 1",
        `issues ${at(1)} 1`,
        `issues ${at(1)} 2`,
        "comments - 1",
      ],
      fetched: { issue: [1, 2, 3] },
    },
  },
  {
    name: "a row shown older than the cursor turns the page instead of moving it back",
    page: 2,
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
    expect: {
      hits: [
        "issues - 1",
        `issues ${at(2)} 1`,
        `issues ${at(2)} 2`,
        `issues ${at(5)} 1`,
        "comments - 1",
      ],
      fetched: { issue: [1, 2, 3, 4, 5] },
    },
  },
  {
    name: "a row shown newer than its place does not skip the rows after it",
    page: 2,
    server: {
      issues: [edited(1, 1), shown(2, 9, 2), edited(3, 3), edited(4, 4)],
      comments: [],
    },
    expect: {
      hits: [
        "issues - 1",
        `issues ${at(9)} 1`,
        "issues - 2",
        `issues ${at(4)} 1`,
        "comments - 1",
      ],
      fetched: { issue: [1, 2, 3, 4] },
    },
  },
  {
    name: "a later run resumes from each endpoint's last update",
    before: {
      issues: [edited(1, 1)],
      comments: [comment(10, { updated_at: at(2) })],
    },
    server: {
      issues: [edited(1, 1), edited(2, 3)],
      comments: [
        comment(10, { updated_at: at(2) }),
        comment(11, { updated_at: at(4) }),
      ],
    },
    expect: {
      hits: [`issues ${at(1)} 1`, `comments ${at(2)} 1`],
      fetched: { issue: [1, 2], comment: [10, 11] },
    },
  },
];

Testing.each("Github tail", tails, async (it) => {
  const state: Testing.Github = structuredClone(it.before ?? it.server);
  const fake = Testing.github(state);
  const source = Github.source(config(fake.url), { page: it.page ?? 10 });
  const ctx = Testing.ctx(Testing.scope());
  const before =
    it.before === undefined ? [] : await Testing.pages(source.tail(ctx, null));
  Object.assign(state, structuredClone(it.server));
  fake.hits.length = 0;
  const pages = await Testing.pages(
    source.tail(ctx, before.at(-1)?.cursor ?? null),
  ).finally(fake.stop);
  expect({ hits: fake.hits, fetched: Testing.fetched(pages) }).toEqual(
    it.expect,
  );
});

type Metered = {
  name: string;
  issues: number;
  quota: { limit: number; remaining: number; reset: number };
  budget?: number;
  patience?: number;
  runs?: number;
  rest?: number;
  expect: {
    end: Engine.End["end"];
    until?: number;
    hits: number;
    low: number;
    issues: number;
  };
};

const hour = 3_600_000;
const fresh = { limit: 10, remaining: 10, reset: epoch + hour };

const metered: Metered[] = [
  {
    name: "requests stop at the reserve and the bucket is held",
    issues: 12,
    quota: fresh,
    expect: {
      end: "waiting",
      until: epoch + hour,
      hits: 8,
      low: 2,
      issues: 9,
    },
  },
  {
    name: "a run while held sends nothing",
    issues: 12,
    quota: fresh,
    runs: 3,
    expect: {
      end: "waiting",
      until: epoch + hour,
      hits: 8,
      low: 2,
      issues: 9,
    },
  },
  {
    name: "a run after the reset picks up where the last one stopped",
    issues: 12,
    quota: fresh,
    runs: 2,
    rest: hour,
    expect: { end: "done", hits: 13, low: 2, issues: 12 },
  },
  {
    name: "a reset within patience is slept through",
    issues: 12,
    quota: { ...fresh, reset: epoch + 30_000 },
    patience: 60_000,
    expect: { end: "done", hits: 13, low: 2, issues: 12 },
  },
  {
    name: "a refused request is not repeated",
    issues: 12,
    quota: { ...fresh, remaining: 0 },
    runs: 3,
    expect: {
      end: "waiting",
      until: epoch + hour,
      hits: 1,
      low: 0,
      issues: 0,
    },
  },
  {
    name: "the budget caps the requests of a run",
    issues: 12,
    quota: { ...fresh, limit: 5000, remaining: 5000 },
    budget: 3,
    expect: { end: "budget", hits: 3, low: 4997, issues: 4 },
  },
];

Testing.each("Github under a quota", metered, async (it) => {
  const clock = Testing.clock();
  const meter = Testing.meter(clock, it.quota);
  const fake = Testing.github(
    {
      issues: Array.from({ length: it.issues }, (_, i) => edited(i + 1, i + 1)),
      comments: [],
    },
    meter,
  );
  const at = Testing.scope();
  const d = {
    at,
    source: Github.source(config(fake.url), { page: 2 }),
    http: { ...Testing.http, patience: it.patience ?? Testing.http.patience },
    clock,
  };
  const runs = async () => {
    const summaries: Engine.Summary[] = [];
    for (const _ of Array.from({ length: it.runs ?? 1 })) {
      summaries.push(await Engine.run(d, { budget: it.budget ?? 100 }));
      await clock.sleep(it.rest ?? 0);
    }
    return summaries;
  };
  const summaries = await runs().finally(fake.stop);
  const gaps = meter.times.slice(1).map((time, i) => time - meter.times[i]!);
  expect(summaries.at(-1)).toMatchObject({
    end: it.expect.end,
    ...(it.expect.until === undefined ? {} : { until: it.expect.until }),
  });
  expect({
    hits: fake.hits.length,
    low: meter.low,
    issues: Testing.ids(at, "threads").length,
    paced: gaps.every((gap) => gap >= 1000),
  }).toEqual({
    hits: it.expect.hits,
    low: it.expect.low,
    issues: it.expect.issues,
    paced: true,
  });
});
