import { afterAll, beforeAll, expect, spyOn } from "bun:test";
import fs from "fs";
import path from "path";
import { build } from "@spader/zargs";
import { Hn } from "@spigot/core/hn/hn";
import { Provider } from "@spigot/core/provider";
import { Store } from "@spigot/core/store";
import { Testing as Core } from "@spigot/core/testing";
import { z } from "zod";
import { Cli } from "../src/cli";
import { Config } from "../src/config";
import { Render } from "../src/render";
import { Shared } from "../src/shared";
import { Testing } from "./testing";

const { thread, message } = Core;

const day = (n: number) => Core.epoch + n * 86_400_000;

const dir = path.join(Testing.tmp, "hn");

const plain = Provider.define({
  name: "plain",
  config: z.object({}),
  run: async () => {},
});

const source = (name: string, provider: Provider.Any, config: unknown) => ({
  name,
  provider,
  config,
  index: Config.index(dir),
  file: Config.store(dir, name),
});

const hn = (name: string) => source(name, Hn.provider(), Hn.Config.parse({}));

const g = source("g", plain, {});

const one: Config = { dir, sources: { hn: hn("hn"), g } };

const two: Config = { dir, sources: { hn: hn("hn"), hn2: hn("hn2"), g } };

const none: Config = { dir, sources: { g } };

const story = (id: number, extra: Partial<Store.Thread>) =>
  thread({ id, author: "pg", time: day(id), ...extra });

const reply = (id: number, root: number, parent: number, text: string) =>
  message({ id, thread: root, parent, author: "u", time: day(id), text });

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

const told = (id: number, extra: Partial<Hn.Row>) =>
  item(id, { type: "story", descendants: 0, ...extra });

const list = (...ids: number[]) => JSON.stringify(ids);

// Story 1 ranks 3 then 2; 9 is not in its kids and was deleted after the
// index took its text; 6 is dead with a reply under it.
const rows: Partial<Store.Rows> = {
  threads: [
    story(1, {
      title: "A crash",
      link: "https://a.example",
      text: "It fails.",
    }),
    story(20, { author: "dang", title: "Other", text: "Mentions A here." }),
    story(30, {
      author: "hr",
      title: "Hiring A",
      link: "https://jobs.example",
    }),
    story(40, { title: "A flagged" }),
    story(41, { title: "A removed" }),
  ],
  messages: [
    reply(2, 1, 1, "A again"),
    reply(3, 1, 1, "A twice"),
    reply(4, 1, 3, "A thrice"),
    reply(5, 1, 4, "A deep"),
    reply(6, 1, 2, "A dead one"),
    reply(7, 1, 6, "under dead"),
    reply(9, 1, 1, "secret"),
    reply(10, 1, 9, "A orphan"),
    reply(13, 1, 3, "A fourth"),
    reply(21, 20, 20, "A elsewhere"),
    reply(50, 49, 49, "A stray"),
  ],
};

const items: Hn.Row[] = [
  told(1, { score: 5, descendants: 9, kids: list(3, 2) }),
  item(2, { kids: list(6) }),
  item(3, { kids: list(13, 4) }),
  item(4, { kids: list(5) }),
  item(5),
  item(6, { dead: 1, kids: list(7) }),
  item(7),
  item(9, { deleted: 1, kids: list(10) }),
  item(10),
  item(13),
  told(20, { score: 9, descendants: 1, kids: list(21) }),
  item(21),
  told(30, { type: "job", score: 2, descendants: null }),
  told(40, { score: 50, dead: 1 }),
  told(41, { score: null, descendants: null, deleted: 1 }),
  item(50),
];

const others: Partial<Store.Rows> = {
  threads: [story(1, { author: "q", title: "Z other", time: day(3) })],
  messages: [
    reply(2, 1, 1, "Z one"),
    reply(3, 1, 1, "Z two"),
    reply(4, 1, 1, "Z three"),
    reply(5, 1, 1, "Z four"),
    reply(6, 1, 2, "Z under"),
  ],
};

const theirs: Hn.Row[] = [
  told(1, { score: 4, kids: list(2, 3, 4, 5) }),
  item(2, { kids: list(6) }),
  ...[3, 4, 5, 6].map((id) => item(id)),
];

function keep(name: string, rows: Hn.Row[]): void {
  const db = Provider.open(Config.store(dir, name));
  db.exec(Hn.tables);
  const put = db.query<unknown, Hn.Row>(
    `insert into items (id, type, time, parent, root, score, descendants, kids, dead, deleted)
     values ($id, $type, $time, $parent, $root, $score, $descendants, $kids, $dead, $deleted)`,
  );
  for (const r of rows) put.run(r);
  db.close();
}

beforeAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  const index = Store.open(Config.index(dir), true);
  Core.scope(
    { threads: [thread({ id: 1, title: "A elsewhere" })] },
    "g",
    index,
  );
  Core.scope(rows, "hn", index);
  Core.scope(others, "hn2", index);
  index.close();
  keep("hn", items);
  keep("hn2", theirs);
});

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

type Test = {
  name: string;
  config?: Config;
  argv: string[];
  expect: { out: string } | { error: string };
};

const read = {
  story: "spigot hn thread <id> reads a story and its comments",
  comment:
    "spigot hn thread <id> reads a comment with its story, parents, and replies",
};

const head = `1  story  pg  2026-01-02 00:00  5 points  9 comments
A crash
https://a.example

It fails.
`;

const tests: Test[] = [
  {
    name: "stories by points, with urls and snippets",
    argv: ["hn", "stories", "A"],
    expect: {
      out: `3 stories · showing 3 · most points first

2026-01-21  Other  9 points  1 comment  20
  Mentions A here.


2026-01-02  A crash  5 points  9 comments  1
  https://a.example


2026-01-31  job  Hiring A  2 points  30
  https://jobs.example

${read.story}`,
    },
  },
  {
    name: "stories newest first since a date, dead and deleted included",
    argv: ["hn", "stories", "A", "--sort", "new", "-s", "2026-01-21", "--dead"],
    expect: {
      out: `4 stories · showing 4 · newest first · since 2026-01-21 · dead and deleted included

2026-02-11  A removed  0 points  [deleted]  41


2026-02-10  A flagged  50 points  0 comments  [dead]  40


2026-01-31  job  Hiring A  2 points  30
  https://jobs.example


2026-01-21  Other  9 points  1 comment  20
  Mentions A here.

${read.story}`,
    },
  },
  {
    name: "stories with at least some points",
    argv: ["hn", "stories", "A", "--min", "5", "-n", "1"],
    expect: {
      out: `2 stories · showing 1 · most points first · ≥ 5 points

2026-01-21  Other  9 points  1 comment  20
  Mentions A here.

${read.story}`,
    },
  },
  {
    name: "no stories match",
    argv: ["hn", "stories", "Q"],
    expect: { out: "no stories match · most points first" },
  },
  {
    name: "comments grouped by story, capped, by direct replies",
    argv: ["hn", "comments", "A"],
    expect: {
      out: `8 comments in 3 threads · showing 5 in 3 threads · most replies first

2026-01-02  A crash  5 points  9 comments  1
  ▌ 2026-01-04  u  2 replies  3
    A twice
  ▌ 2026-01-05  u  1 reply  4
    A thrice
  ▌ 2026-01-03  u  1 reply  2
    A again
  [+3 more: spigot hn comments A --in 1]


[story not in the database]  49
  ▌ 2026-02-20  u  50
    A stray


2026-01-21  Other  9 points  1 comment  20
  ▌ 2026-01-22  u  21
    A elsewhere

${read.comment}`,
    },
  },
  {
    name: "comments newest first since a date",
    argv: ["hn", "comments", "A", "--sort", "new", "-s", "2026-01-11"],
    expect: {
      out: `4 comments in 3 threads · showing 4 in 3 threads · newest first · since 2026-01-11

[story not in the database]  49
  ▌ 2026-02-20  u  50
    A stray


2026-01-21  Other  9 points  1 comment  20
  ▌ 2026-01-22  u  21
    A elsewhere


2026-01-02  A crash  5 points  9 comments  1
  ▌ 2026-01-14  u  13
    A fourth
  ▌ 2026-01-11  u  10
    A orphan

${read.comment}`,
    },
  },
  {
    name: "comments in the thread of a comment",
    argv: ["hn", "comments", "A", "--in", "5", "-n", "2", "--sort", "rank"],
    expect: {
      out: `6 comments in 1 thread · showing 2 in 1 thread · best match first

2026-01-02  A crash  5 points  9 comments  1
  ▌ 2026-01-14  u  13
    A fourth
  ▌ 2026-01-11  u  10
    A orphan
  [+4 more: raise -n]

${read.comment}`,
    },
  },
  {
    name: "a story in HN's order, with the command for the next page",
    argv: ["hn", "thread", "1", "-n", "2"],
    expect: {
      out: `${head}
showing 1–2 of 7 replies · depth ≤ 3 · 2 dead replies hidden (--dead)

▌ 3  u  2026-01-04 00:00  3 replies
A twice

  ▌ 13  u  2026-01-14 00:00
  A fourth

… 5 more: spigot hn thread 1 --after 13 -n 2`,
    },
  },
  {
    name: "the next page of a story",
    argv: ["hn", "thread", "1", "-n", "2", "--after", "13"],
    expect: {
      out: `${head}
showing 3–4 of 7 replies · depth ≤ 3 · 2 dead replies hidden (--dead)

  ▌ 4  u  2026-01-05 00:00  1 reply
  A thrice

    ▌ 5  u  2026-01-06 00:00
    A deep

… 3 more: spigot hn thread 1 --after 5 -n 2`,
    },
  },
  {
    name: "a deleted reply holds its place but not its text",
    argv: ["hn", "thread", "1", "--after", "2"],
    expect: {
      out: `${head}
showing 6–7 of 7 replies · depth ≤ 3 · 2 dead replies hidden (--dead)

▌ 9  [deleted]  2026-01-10 00:00  1 reply

  ▌ 10  u  2026-01-11 00:00
  A orphan`,
    },
  },
  {
    name: "dead replies on request, folded, with every option in the next command",
    argv: ["hn", "thread", "1", "--dead", "--depth", "1", "-n", "2"],
    expect: {
      out: `${head}
showing 1–2 of 3 replies · depth ≤ 1

▌ 3  u  2026-01-04 00:00  3 replies
A twice
  [3 replies: spigot hn thread 3]

▌ 2  u  2026-01-03 00:00  2 replies
A again
  [2 replies: spigot hn thread 2]

… 1 more: spigot hn thread 1 --after 2 -n 2 --depth 1 --dead`,
    },
  },
  {
    name: "a comment under its story and the comments it answers, capped",
    argv: ["hn", "thread", "4", "--cap", "3"],
    expect: {
      out: `1  story  A crash
↳ 3  u: A twice
4  comment  u  2026-01-05 00:00  1 reply
A t… [+5 chars]

showing 1–1 of 1 reply · depth ≤ 3

▌ 5  u  2026-01-06 00:00
A d… [+3 chars]`,
    },
  },
  {
    name: "a job with no replies",
    argv: ["hn", "thread", "30"],
    expect: {
      out: `30  job  hr  2026-01-31 00:00  2 points
Hiring A
https://jobs.example

no replies · depth ≤ 3`,
    },
  },
  {
    name: "a cursor hidden as dead",
    argv: ["hn", "thread", "1", "--after", "7"],
    expect: { error: "7 is not a visible reply here" },
  },
  {
    name: "an id that is not held",
    argv: ["hn", "thread", "99"],
    expect: { error: "no thread 99" },
  },
  {
    name: "comments in a thread that is not held",
    argv: ["hn", "comments", "A", "--in", "99"],
    expect: { error: "no thread 99" },
  },
  {
    name: "a bad query",
    argv: ["hn", "stories", '"'],
    expect: { error: 'bad FTS5 query "\\"": unterminated string; quote words' },
  },
  {
    name: "a config without an hn source",
    config: none,
    argv: ["hn", "stories", "A"],
    expect: { error: "no source in the config runs the hn provider" },
  },
  {
    name: "a config with two hn sources wants one named",
    config: two,
    argv: ["hn", "thread", "1"],
    expect: {
      error:
        "2 sources in the config run the hn provider (hn, hn2); pick one with --source",
    },
  },
  {
    name: "a source that is not hn",
    argv: ["hn", "stories", "A", "--source", "g"],
    expect: { error: "g runs the plain provider, not hn" },
  },
  {
    name: "a source the config does not have",
    argv: ["hn", "stories", "A", "--source", "q"],
    expect: { error: "no source named q" },
  },
  {
    name: "stories in a named source",
    config: two,
    argv: ["hn", "stories", "Z", "--source", "hn2"],
    expect: {
      out: `1 story · showing 1 · most points first

2026-01-04  Z other  4 points  0 comments  1

spigot hn thread <id> --source hn2 reads a story and its comments`,
    },
  },
  {
    name: "comments in a named source carry it into the next command",
    config: two,
    argv: ["hn", "comments", "Z", "--source", "hn2", "--sort", "new"],
    expect: {
      out: `5 comments in 1 thread · showing 3 in 1 thread · newest first

2026-01-04  Z other  4 points  0 comments  1
  ▌ 2026-01-07  u  6
    Z under
  ▌ 2026-01-06  u  5
    Z four
  ▌ 2026-01-05  u  4
    Z three
  [+2 more: spigot hn comments Z --in 1 --sort new --source hn2]

spigot hn thread <id> --source hn2 reads a comment with its story, parents, and replies`,
    },
  },
  {
    name: "a thread in a named source carries it into the next command",
    config: two,
    argv: ["hn", "thread", "1", "--source", "hn2", "--depth", "1", "-n", "1"],
    expect: {
      out: `1  story  q  2026-01-04 00:00  4 points  0 comments
Z other

showing 1–1 of 4 replies · depth ≤ 1

▌ 2  u  2026-01-03 00:00  1 reply
Z one
  [1 reply: spigot hn thread 2 --source hn2]

… 3 more: spigot hn thread 1 --after 2 -n 1 --depth 1 --source hn2`,
    },
  },
];

// Bun cannot set process.exitCode back to undefined, so a failure is caught
// at Shared.fail before it would set the code for every later test.
Testing.each("hn", tests, async (it) => {
  const out: string[] = [];
  const errors: string[] = [];
  const log = spyOn(Shared, "print").mockImplementation((text) => {
    out.push(text);
  });
  const fail = spyOn(Shared, "fail").mockImplementation((error) => {
    errors.push(error instanceof Error ? error.message : String(error));
  });
  const run = Core.deps();
  const d: Shared.Deps = {
    config: it.config ?? one,
    clock: run.clock,
    run,
    tty: false,
    term: Render.plain,
  };
  await build(Cli.def(d))
    .parseAsync(it.argv)
    .finally(() => {
      log.mockRestore();
      fail.mockRestore();
    });
  if ("out" in it.expect) {
    expect(errors).toEqual([]);
    expect(out.join("\n")).toBe(it.expect.out);
    return;
  }
  expect(out).toEqual([]);
  expect(errors.join("\n")).toContain(it.expect.error);
});
