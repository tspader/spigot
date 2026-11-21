import { afterAll, expect } from "bun:test";
import fs from "fs";
import path from "path";
import { Fail } from "../src/fail";
import { Db } from "../src/hn/db";
import { Hn } from "../src/hn/hn";
import { Search } from "../src/hn/search";
import { Thread } from "../src/hn/thread";
import { Provider } from "../src/provider";
import { Store } from "../src/store";
import { Testing } from "./testing";

const { thread, message } = Testing;

const day = (n: number) => Testing.epoch + n * 86_400_000;

const story = (id: number, extra: Partial<Store.Thread> = {}) =>
  thread({ id, author: "A", time: day(id), title: "A", ...extra });

const said = (
  id: number,
  root: number | null,
  extra: Partial<Store.Message> = {},
) =>
  message({
    id,
    thread: root,
    parent: root,
    author: "B",
    time: day(id),
    text: "A",
    ...extra,
  });

const item = (id: number, extra: Partial<Hn.Row> = {}): Hn.Row => ({
  id,
  type: "comment",
  time: null,
  parent: null,
  root: null,
  score: null,
  descendants: null,
  kids: null,
  dead: 0,
  deleted: 0,
  ...extra,
});

const told = (id: number, extra: Partial<Hn.Row> = {}) =>
  item(id, { type: "story", score: 1, descendants: 0, ...extra });

const list = (...ids: number[]) => JSON.stringify(ids);

type Seed = {
  index: Partial<Store.Rows>;
  items: Hn.Row[];
  other?: Partial<Store.Rows>;
};

const dir = path.join(Testing.tmp, "hn-read");

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const insert = `insert into items (id, type, time, parent, root, score, descendants, kids, dead, deleted)
  values ($id, $type, $time, $parent, $root, $score, $descendants, $kids, $dead, $deleted)`;

const built = new Map<Seed, Db.Files>();

// The files are scratch; syncing them made each seed cost a fifth of a second.
const fast = "pragma synchronous = off";

// Each seed is written once. Another source goes in first, so the hn
// source's key is not 1.
function files(seed: Seed): Db.Files {
  const done = built.get(seed);
  if (done !== undefined) return done;
  const at = path.join(dir, String(built.size));
  fs.rmSync(at, { recursive: true, force: true });
  const f = {
    name: "hn",
    index: path.join(at, "index.sqlite"),
    file: path.join(at, "hn.sqlite"),
  };
  const index = Store.open(f.index, true);
  index.exec(fast);
  Testing.scope(seed.other ?? {}, "other", index);
  Testing.scope(seed.index, "hn", index);
  index.close();
  const db = Provider.open(f.file);
  db.exec(fast);
  db.exec(Hn.tables);
  const put = db.query<unknown, Hn.Row>(insert);
  for (const r of seed.items) put.run(r);
  db.close();
  built.set(seed, f);
  return f;
}

function run<T>(seed: Seed, fn: (at: Store.Scope) => T) {
  return Testing.outcome(() => {
    const at = Db.open(files(seed));
    return Promise.resolve()
      .then(() => fn(at))
      .finally(() => at.db.close());
  }, Fail.Error);
}

const empty: Seed = { index: {}, items: [] };

type Opened = {
  name: string;
  files: (f: Db.Files) => Db.Files;
  expect: Fail.Kind | null;
};

const opened: Opened[] = [
  { name: "an index and a provider file", files: (f) => f, expect: null },
  {
    name: "a provider file that is not there",
    files: (f) => ({ ...f, file: `${f.file}.gone` }),
    expect: "no-db",
  },
  {
    name: "an index that is not there",
    files: (f) => ({ ...f, index: `${f.index}.gone` }),
    expect: "no-db",
  },
  {
    name: "a source the index does not hold",
    files: (f) => ({ ...f, name: "zz" }),
    expect: "unsynced",
  },
];

Testing.each("Hn.Db.open", opened, async (it) => {
  const f = it.files(files(empty));
  const { value, error } = await Testing.outcome(() => Db.open(f), Fail.Error);
  expect(error?.kind ?? null).toBe(it.expect);
  if (value === undefined) return;
  expect(
    value.db
      .query<{ n: number }, []>("select count(*) as n from hn.items")
      .get()?.n,
  ).toBe(0);
  expect(() => value.db.exec("delete from hn.items")).toThrow("readonly");
  value.db.close();
});

const sorted = <T>(keys: T[]): T[] =>
  keys.toSorted((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

type Stories = {
  name: string;
  seed: Seed;
  options?: Partial<Search.StoryOptions>;
  expect: {
    rows?: Store.Id[];
    order?: Store.Id[];
    total?: number;
    first?: Partial<Search.Story>;
    error?: Fail.Kind;
  };
};

const base: Search.StoryOptions = {
  query: "A",
  limit: 20,
  sort: "top",
  min: 0,
  dead: false,
};

const three = [told(1), told(2), told(3)];

const stories: Stories[] = [
  {
    name: "titles, text, and links match",
    seed: {
      index: {
        threads: [
          story(1),
          story(2, { title: "B", text: "A" }),
          story(3, { title: "B", link: "https://A.example" }),
          story(4, { title: "B" }),
        ],
      },
      items: [...three, told(4)],
    },
    expect: { rows: [1, 2, 3], total: 3 },
  },
  {
    name: "a row joins what the index and items hold",
    seed: {
      index: { threads: [story(1, { link: "L" })] },
      items: [told(1, { type: "job", score: 5, descendants: 3 })],
    },
    expect: {
      first: {
        id: 1,
        type: "job",
        by: "A",
        time: day(1),
        title: "A",
        link: "L",
        score: 5,
        descendants: 3,
        dead: 0,
        deleted: 0,
        snippet: null,
      },
    },
  },
  {
    name: "a match outside the title carries a snippet",
    seed: {
      index: { threads: [story(1, { title: "T", text: "x A y" })] },
      items: [told(1)],
    },
    expect: { first: { snippet: Testing.line("x «A» y") } },
  },
  {
    name: "min leaves out stories with fewer points",
    seed: {
      index: { threads: [story(1), story(2), story(3)] },
      items: [
        told(1, { score: 5 }),
        told(2, { score: 10 }),
        told(3, { score: 20 }),
      ],
    },
    options: { min: 10 },
    expect: { rows: [2, 3], total: 2 },
  },
  {
    name: "dead and deleted stories are hidden",
    seed: {
      index: { threads: [story(1), story(2), story(3)] },
      items: [told(1), told(2, { dead: 1 }), told(3, { deleted: 1 })],
    },
    expect: { rows: [1], total: 1 },
  },
  {
    name: "dead and deleted stories are shown on request",
    seed: {
      index: { threads: [story(1), story(2), story(3)] },
      items: [told(1), told(2, { dead: 1 }), told(3, { deleted: 1 })],
    },
    options: { dead: true, sort: "new" },
    expect: { order: [3, 2, 1], first: { deleted: 1, dead: 0 } },
  },
  {
    name: "since compares the story's time, not its id",
    seed: {
      index: {
        threads: [
          story(1, { time: day(5) }),
          story(2, { time: day(1) }),
          story(3, { time: day(3) }),
        ],
      },
      items: three,
    },
    options: { since: day(3) },
    expect: { rows: [1, 3], total: 2 },
  },
  {
    name: "top puts the most points first, then the newest",
    seed: {
      index: { threads: [story(1), story(2), story(3)] },
      items: [
        told(1, { score: 5 }),
        told(2, { score: 9 }),
        told(3, { score: 5 }),
      ],
    },
    expect: { order: [2, 3, 1] },
  },
  {
    name: "new puts the newest first by time",
    seed: {
      index: {
        threads: [
          story(1, { time: day(3) }),
          story(2, { time: day(1) }),
          story(3, { time: day(2) }),
        ],
      },
      items: three,
    },
    options: { sort: "new" },
    expect: { order: [1, 3, 2] },
  },
  {
    name: "limit cuts the rows but not the total",
    seed: {
      index: { threads: [story(1), story(2), story(3)] },
      items: [
        told(1, { score: 3 }),
        told(2, { score: 2 }),
        told(3, { score: 1 }),
      ],
    },
    options: { limit: 2 },
    expect: { order: [1, 2], total: 3 },
  },
  {
    name: "a story missing from items is live and unscored",
    seed: { index: { threads: [story(1)] }, items: [] },
    expect: {
      first: {
        id: 1,
        type: null,
        score: null,
        descendants: null,
        dead: 0,
        deleted: 0,
      },
    },
  },
  {
    name: "a story missing from items has no points to meet a minimum",
    seed: { index: { threads: [story(1)] }, items: [] },
    options: { min: 1 },
    expect: { rows: [], total: 0 },
  },
  {
    name: "an item missing from the index is not found",
    seed: { index: { threads: [story(1)] }, items: [told(1), told(2)] },
    expect: { rows: [1], total: 1 },
  },
  {
    name: "other sources in the index are left out",
    seed: {
      index: { threads: [story(1)] },
      items: [told(1)],
      other: { threads: [story(1), story(2)] },
    },
    expect: { rows: [1], total: 1 },
  },
  {
    name: "a query fts5 cannot parse",
    seed: { index: {}, items: [] },
    options: { query: '"' },
    expect: { error: "bad-query" },
  },
  {
    name: "a column the index does not have",
    seed: { index: {}, items: [] },
    options: { query: "score:A" },
    expect: { error: "bad-query" },
  },
];

Testing.each("Hn.Search.stories", stories, async (it) => {
  const { value, error } = await run(it.seed, (at) =>
    Search.stories(at, { ...base, ...it.options }),
  );
  expect(error?.kind).toBe(it.expect.error);
  if (value === undefined) return;
  const e = it.expect;
  const ids = value.rows.map((row) => row.id);
  if (e.rows !== undefined) expect(sorted(ids)).toEqual(sorted(e.rows));
  if (e.order !== undefined) expect(ids).toEqual(e.order);
  if (e.total !== undefined) expect(value.total).toBe(e.total);
  if (e.first !== undefined) expect(value.rows[0]).toMatchObject(e.first);
});

type Group = [Store.Id | null, Store.Id[]];

type Comments = {
  name: string;
  seed: Seed;
  options?: Partial<Search.CommentOptions>;
  expect: {
    groups?: Group[];
    order?: (Store.Id | null)[];
    total?: number;
    threads?: number;
    first?: {
      story?: Partial<Search.Story> | null;
      total?: number;
      hits?: Partial<Search.Hit>[];
    };
    error?: Fail.Kind;
  };
};

const options: Search.CommentOptions = { query: "A", limit: 20, sort: "top" };

const four: Seed = {
  index: {
    threads: [story(1), story(2)],
    messages: [said(11, 1), said(12, 1), said(13, 1), said(14, 1), said(21, 2)],
  },
  items: [told(1), told(2), ...[11, 12, 13, 14, 21].map((id) => item(id))],
};

const comments: Comments[] = [
  {
    name: "hits group under their story",
    seed: {
      index: {
        threads: [story(1), story(2)],
        messages: [said(11, 1), said(12, 1), said(21, 2)],
      },
      items: [told(1), told(2), item(11), item(12), item(21)],
    },
    expect: {
      groups: [
        [1, [11, 12]],
        [2, [21]],
      ],
      total: 3,
      threads: 2,
    },
  },
  {
    name: "a group carries its story with points and comments",
    seed: {
      index: {
        threads: [story(1, { title: "T", link: "L" })],
        messages: [said(11, 1)],
      },
      items: [told(1, { score: 7, descendants: 4 }), item(11)],
    },
    expect: {
      first: {
        story: {
          id: 1,
          type: "story",
          by: "A",
          title: "T",
          link: "L",
          score: 7,
          descendants: 4,
          snippet: null,
        },
      },
    },
  },
  {
    name: "a hit counts its direct replies as items lists them",
    seed: {
      index: { messages: [said(11, 1)] },
      items: [item(11, { kids: list(12, 13) })],
    },
    expect: {
      first: {
        hits: [
          {
            id: 11,
            by: "B",
            time: day(11),
            replies: 2,
            snippet: Testing.line("«A»"),
          },
        ],
      },
    },
  },
  {
    name: "top puts the most direct replies first",
    seed: {
      index: {
        messages: [
          said(11, 1),
          said(21, 2),
          said(31, 3),
          said(32, 3, { parent: 31, text: "B" }),
          said(33, 3, { parent: 31, text: "B" }),
        ],
      },
      items: [
        item(11, { kids: list(15) }),
        item(21, { kids: list(22, 23, 24) }),
        item(31),
      ],
    },
    expect: { order: [2, 1, 3], first: { hits: [{ id: 21, replies: 3 }] } },
  },
  {
    name: "rank puts the best match first",
    seed: {
      index: {
        messages: [
          said(11, 1, { text: "A A A", time: day(1) }),
          said(21, 2, { text: "A B C D E F G H", time: day(2) }),
          said(31, 3, { text: "B" }),
        ],
      },
      items: [item(11), item(21), item(31)],
    },
    options: { sort: "rank" },
    expect: { order: [1, 2] },
  },
  {
    name: "new puts the newest first by time",
    seed: {
      index: {
        messages: [
          said(11, 1, { time: day(3) }),
          said(21, 2, { time: day(1) }),
          said(31, 3, { time: day(2) }),
        ],
      },
      items: [item(11), item(21), item(31)],
    },
    options: { sort: "new" },
    expect: { order: [1, 3, 2] },
  },
  {
    name: "a group shows three hits and counts the rest",
    seed: four,
    options: { sort: "new" },
    expect: {
      groups: [
        [2, [21]],
        [1, [12, 13, 14]],
      ],
      first: { total: 1 },
      total: 5,
      threads: 2,
    },
  },
  {
    name: "limit cuts hits across groups but not the counts",
    seed: four,
    options: { sort: "new", limit: 2 },
    expect: {
      groups: [
        [2, [21]],
        [1, [14]],
      ],
      total: 5,
      threads: 2,
    },
  },
  {
    name: "in a story keeps its thread and lifts the cap",
    seed: four,
    options: { in: 1 },
    expect: { groups: [[1, [11, 12, 13, 14]]], total: 4, threads: 1 },
  },
  {
    name: "in a comment searches its story's thread",
    seed: four,
    options: { in: 12 },
    expect: { groups: [[1, [11, 12, 13, 14]]] },
  },
  {
    name: "in a story held only through its comments",
    seed: {
      index: { messages: [said(91, 9), said(92, 9), said(11, 1)] },
      items: [],
    },
    options: { in: 9 },
    expect: { groups: [[9, [91, 92]]], first: { story: null } },
  },
  {
    name: "in an id that is not held",
    seed: four,
    options: { in: 99 },
    expect: { error: "not-found" },
  },
  {
    name: "dead and deleted comments are hidden",
    seed: {
      index: { messages: [said(11, 1), said(12, 1), said(13, 1)] },
      items: [item(11), item(12, { dead: 1 }), item(13, { deleted: 1 })],
    },
    expect: { groups: [[1, [11]]], total: 1 },
  },
  {
    name: "since compares the comment's time",
    seed: {
      index: {
        messages: [
          said(11, 1, { time: day(5) }),
          said(12, 1, { time: day(1) }),
        ],
      },
      items: [item(11), item(12)],
    },
    options: { since: day(3) },
    expect: { groups: [[1, [11]]], total: 1 },
  },
  {
    name: "a comment missing from items is live with no replies",
    seed: { index: { messages: [said(11, 1)] }, items: [] },
    expect: { first: { hits: [{ id: 11, replies: 0 }] } },
  },
  {
    name: "a story missing from items still heads its group",
    seed: {
      index: { threads: [story(1, { title: "T" })], messages: [said(11, 1)] },
      items: [item(11)],
    },
    expect: {
      first: { story: { id: 1, title: "T", type: null, score: null } },
    },
  },
  {
    name: "comments whose story is not held group without one",
    seed: {
      index: {
        messages: [
          said(11, 5, { time: day(2) }),
          said(12, null, { parent: 4, time: day(1) }),
        ],
      },
      items: [item(11), item(12)],
    },
    options: { sort: "new" },
    expect: {
      groups: [
        [5, [11]],
        [null, [12]],
      ],
      first: { story: null },
    },
  },
  {
    name: "other sources in the index are left out",
    seed: {
      index: { messages: [said(12, 1)] },
      items: [item(12)],
      other: { messages: [said(11, 1)] },
    },
    expect: { groups: [[1, [12]]], total: 1 },
  },
  {
    name: "a query fts5 cannot parse",
    seed: { index: {}, items: [] },
    options: { query: "A AND" },
    expect: { error: "bad-query" },
  },
];

Testing.each("Hn.Search.comments", comments, async (it) => {
  const { value, error } = await run(it.seed, (at) =>
    Search.comments(at, { ...options, ...it.options }),
  );
  expect(error?.kind).toBe(it.expect.error);
  if (value === undefined) return;
  const e = it.expect;
  const groups = value.groups.map(
    (g): Group => [g.thread, sorted(g.hits.map((h) => h.id))],
  );
  if (e.groups !== undefined) expect(sorted(groups)).toEqual(sorted(e.groups));
  if (e.order !== undefined)
    expect(value.groups.map((g) => g.thread)).toEqual(e.order);
  if (e.total !== undefined) expect(value.total).toBe(e.total);
  if (e.threads !== undefined) expect(value.threads).toBe(e.threads);
  if (e.first !== undefined) expect(value.groups[0]).toMatchObject(e.first);
});

const reply = (
  id: number,
  parent: number,
  extra: Partial<Store.Message> = {},
) => said(id, 1, { parent, text: `C${id}`, ...extra });

// Story 1 ranks 3 then 2 (99 is not held); 8, 12, and 9 are not in its kids
// and follow by time, so 12 comes before 9. Comment 3 ranks 13 before 4.
const tree: Seed = {
  index: {
    threads: [
      story(1, { title: "T", text: "R", link: "L" }),
      story(30, { title: "U" }),
      story(60, { title: "V" }),
    ],
    messages: [
      reply(2, 1),
      reply(3, 1),
      reply(4, 3),
      reply(5, 4),
      reply(6, 2),
      reply(7, 6),
      reply(8, 1),
      reply(9, 1, { text: "gone" }),
      reply(10, 9),
      reply(12, 1, { time: day(8.5) }),
      reply(13, 3),
      said(21, null, { parent: 20 }),
      said(22, null, { parent: 21 }),
      said(31, 30, { time: day(32) }),
      said(32, 30, { time: day(31) }),
      said(51, 50),
      said(52, 50, { parent: 51 }),
    ],
  },
  items: [
    told(1, { score: 5, descendants: 12, kids: list(3, 99, 2) }),
    item(2, { kids: list(6) }),
    item(3, { kids: list(13, 4) }),
    item(4, { kids: list(5) }),
    item(5),
    item(6, { dead: 1, kids: list(7) }),
    item(7),
    item(8, { deleted: 1 }),
    item(9, { deleted: 1, kids: list(10) }),
    item(10),
    item(12),
    item(13),
    item(21),
    item(22),
    item(40),
    item(51),
    item(52),
    told(60),
  ],
  other: {
    messages: [message({ id: 100, thread: 1, parent: 1, text: "O" })],
  },
};

type Threads = {
  name: string;
  id: Store.Id;
  options?: Partial<Thread.Options>;
  expect: {
    rows?: [Store.Id, number, number][];
    next?: Store.Id | null;
    total?: number;
    replies?: number;
    dead?: number;
    path?: Store.Id[];
    story?: Store.Id | null;
    focus?: Partial<Thread.Item>;
    row?: Partial<Thread.Item> & { id: Store.Id };
    error?: Fail.Kind;
  };
};

const ranked: [Store.Id, number, number][] = [
  [3, 1, 0],
  [13, 2, 0],
  [4, 2, 0],
  [5, 3, 0],
  [2, 1, 0],
  [12, 1, 0],
  [9, 1, 0],
  [10, 2, 0],
];

const threads: Threads[] = [
  {
    name: "replies run in kids order, then the rest by time",
    id: 1,
    expect: {
      rows: ranked,
      total: 8,
      replies: 8,
      next: null,
      story: 1,
      path: [],
    },
  },
  {
    name: "the story carries its points and comments from items",
    id: 1,
    expect: {
      focus: {
        id: 1,
        parent: null,
        type: "story",
        by: "A",
        time: day(1),
        title: "T",
        text: "R",
        link: "L",
        score: 5,
        descendants: 12,
        dead: 0,
        deleted: 0,
      },
    },
  },
  {
    name: "dead subtrees are hidden and counted",
    id: 1,
    expect: { dead: 2 },
  },
  {
    name: "dead subtrees are shown on request",
    id: 1,
    options: { dead: true },
    expect: {
      rows: [
        [3, 1, 0],
        [13, 2, 0],
        [4, 2, 0],
        [5, 3, 0],
        [2, 1, 0],
        [6, 2, 0],
        [7, 3, 0],
        [12, 1, 0],
        [9, 1, 0],
        [10, 2, 0],
      ],
      dead: 0,
    },
  },
  {
    name: "a deleted reply holds up its replies but says nothing",
    id: 1,
    expect: { row: { id: 9, by: null, text: null, deleted: 1 } },
  },
  {
    name: "depth folds deeper replies into a count",
    id: 1,
    options: { depth: 2 },
    expect: {
      rows: [
        [3, 1, 0],
        [13, 2, 0],
        [4, 2, 1],
        [2, 1, 0],
        [12, 1, 0],
        [9, 1, 0],
        [10, 2, 0],
      ],
      total: 7,
      replies: 8,
    },
  },
  {
    name: "limit ends the window with a cursor",
    id: 1,
    options: { limit: 2 },
    expect: {
      rows: [
        [3, 1, 0],
        [13, 2, 0],
      ],
      next: 13,
    },
  },
  {
    name: "after continues from the cursor",
    id: 1,
    options: { limit: 2, after: 13 },
    expect: {
      rows: [
        [4, 2, 0],
        [5, 3, 0],
      ],
      next: 5,
    },
  },
  {
    name: "a cursor hidden as dead",
    id: 1,
    options: { after: 7 },
    expect: { error: "not-in-thread" },
  },
  {
    name: "a comment shows its story, its ancestors, and its replies",
    id: 4,
    expect: {
      story: 1,
      path: [3],
      rows: [[5, 1, 0]],
      focus: { id: 4, type: "comment", by: "B", text: "C4" },
    },
  },
  {
    name: "a deleted comment shows with its replies",
    id: 9,
    expect: {
      focus: { id: 9, by: null, text: null, deleted: 1 },
      rows: [[10, 1, 0]],
    },
  },
  {
    name: "a comment without a story is the top of its own thread",
    id: 21,
    expect: { story: null, path: [], rows: [[22, 1, 0]] },
  },
  {
    name: "a comment whose story is not held",
    id: 51,
    expect: { story: null, path: [], rows: [[52, 1, 0]] },
  },
  {
    name: "a story missing from items orders its replies by time",
    id: 30,
    expect: {
      focus: { id: 30, type: null, score: null, descendants: null, dead: 0 },
      rows: [
        [32, 1, 0],
        [31, 1, 0],
      ],
    },
  },
  {
    name: "a story with no replies",
    id: 60,
    expect: { rows: [], total: 0, replies: 0, next: null },
  },
  {
    name: "an item missing from the index",
    id: 40,
    expect: { error: "not-found" },
  },
  { name: "unknown id", id: 99, expect: { error: "not-found" } },
];

Testing.each("Hn.Thread.window", threads, async (it) => {
  const { value, error } = await run(tree, (at) =>
    Thread.window(Thread.load(at, it.id), {
      ...Thread.defaults,
      ...it.options,
    }),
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
  if (e.dead !== undefined) expect(value.dead).toBe(e.dead);
  if (e.path !== undefined) expect(value.path.map((p) => p.id)).toEqual(e.path);
  if (e.story !== undefined) expect(value.story?.id ?? null).toBe(e.story);
  if (e.focus !== undefined) expect(value.focus).toMatchObject(e.focus);
  if (e.row !== undefined)
    expect(value.rows.find((r) => r.post.id === e.row!.id)?.post).toMatchObject(
      e.row,
    );
});
