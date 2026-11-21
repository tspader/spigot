import { afterAll, beforeAll, expect, spyOn } from "bun:test";
import fs from "fs";
import path from "path";
import { build, defaultTheme as t } from "@spader/zargs";
import { Issue } from "@spigot/core/github/issue/issue";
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

const dir = path.join(Testing.tmp, "read");

const plain = Provider.define({
  name: "plain",
  config: z.object({}),
  run: async () => {},
});

const source = (name: string, provider: Provider.Any, config: unknown) => ({
  name,
  provider,
  config,
  index: name === "h" ? path.join(dir, "h.sqlite") : Config.index(dir),
  file: Config.store(dir, name),
});

const config: Config = {
  dir,
  sources: {
    g: source("g", Issue.provider(), { repo: "o/r" }),
    z: source("z", plain, {}),
    h: source("h", plain, {}),
  },
};

const g: Partial<Store.Rows> = {
  authors: [
    { id: 9, name: "U", bot: 0 },
    { id: 8, name: "R", bot: 1 },
  ],
  threads: [
    thread({
      id: 1,
      author: 9,
      time: day(1),
      title: "A crash",
      text: "It fails.",
    }),
    thread({
      id: 2,
      author: 9,
      time: day(2),
      title: "Other",
      text: "Mentions A here.",
    }),
  ],
  messages: [
    message({ id: 11, thread: 1, author: 9, time: day(3), text: "A again" }),
    message({ id: 12, thread: 1, author: 9, time: day(4), text: "A twice" }),
    message({ id: 13, thread: 1, author: 9, time: day(5), text: "A thrice" }),
    message({ id: 14, thread: 1, author: 8, time: day(6), text: "A by a bot" }),
    message({ id: 15, thread: 1, author: 9, time: day(7), text: "A fourth" }),
    message({
      id: 21,
      thread: 2,
      author: 9,
      time: day(8),
      text: "A elsewhere",
    }),
  ],
};

const topic = "304/B C";

const zs: Partial<Store.Rows> = {
  containers: [{ id: 304, name: "S" }],
  authors: [{ id: 1, name: "V", bot: 0 }],
  threads: [thread({ id: topic, container: 304, title: "A topic" })],
  messages: [
    message({
      id: 31,
      thread: topic,
      author: 1,
      time: day(10),
      text: "A chat",
    }),
    message({
      id: 32,
      thread: topic,
      author: 1,
      time: day(9),
      text: "A first",
    }),
    message({
      id: 33,
      thread: topic,
      author: 1,
      time: day(11),
      text: "no match",
    }),
  ],
};

const h: Partial<Store.Rows> = {
  authors: [{ id: 1, name: "W", bot: 0 }],
  threads: [thread({ id: 1, time: day(1), title: "H", text: "A root" })],
  messages: [
    message({ id: 2, thread: 1, author: 1, time: day(2), text: "C" }),
    message({
      id: 3,
      thread: 1,
      parent: 2,
      author: 1,
      time: day(3),
      text: "D",
    }),
    message({
      id: 4,
      thread: 1,
      parent: 3,
      author: 1,
      time: day(4),
      text: "E",
    }),
    message({
      id: 5,
      thread: 1,
      parent: 4,
      author: 1,
      time: day(5),
      text: "F",
    }),
    message({
      id: 6,
      thread: 1,
      parent: 99,
      author: 1,
      time: day(6),
      text: "G",
    }),
  ],
};

beforeAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  const shared = Store.open(Config.index(dir), true);
  Core.scope(g, "g", shared);
  Core.scope(zs, "z", shared);
  shared.close();
  const own = Store.open(config.sources.h!.index, true);
  Core.scope(h, "h", own);
  own.close();
});

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

type Test = {
  name: string;
  argv: string[];
  term?: Render.Term;
  expect: { out: string } | { error: string };
};

const osc = (url: string, text: string) =>
  `\x1b]8;;${url}\x1b\\${text}\x1b]8;;\x1b\\`;

const read = {
  thread: "spigot thread <ref> reads a thread and its messages",
  message:
    "spigot message <ref> reads a message with its thread, parents, and replies",
};

const tests: Test[] = [
  {
    name: "threads by most messages, with links and snippets",
    argv: ["search", "A", "--threads"],
    expect: {
      out: `3 threads · showing 3 · most messages first

2026-01-02  A crash  5 messages  g:1
  https://github.com/o/r/issues/1


2026-01-10  S  A topic  3 messages  'z:304/B C'


2026-01-03  Other  1 message  g:2
  https://github.com/o/r/issues/2
  Mentions A here.

${read.thread}`,
    },
  },
  {
    name: "threads since a date, newest first",
    argv: ["search", "A", "--threads", "-s", "2026-01-03", "--sort", "new"],
    expect: {
      out: `2 threads · showing 2 · newest first · since 2026-01-03

2026-01-10  S  A topic  3 messages  'z:304/B C'


2026-01-03  Other  1 message  g:2
  https://github.com/o/r/issues/2
  Mentions A here.

${read.thread}`,
    },
  },
  {
    name: "threads in a source with its own index",
    argv: ["search", "A", "--threads", "--in", "h"],
    expect: {
      out: `1 thread · showing 1 · most messages first · in h

2026-01-02  H  5 messages  h:1
  A root

${read.thread}`,
    },
  },
  {
    name: "no threads match",
    argv: ["search", "Q", "--threads"],
    expect: { out: "no threads match · most messages first" },
  },
  {
    name: "messages grouped by thread, capped, with links",
    argv: ["search", "A", "--messages", "--sort", "new"],
    expect: {
      out: `7 messages in 3 threads · showing 6 in 3 threads · newest first

2026-01-10  S  A topic  3 messages  'z:304/B C'
  ▌ 2026-01-11  V  z:31
    A chat
  ▌ 2026-01-10  V  z:32
    A first


2026-01-03  Other  1 message  g:2
  ▌ 2026-01-09  U  g:21
    https://github.com/o/r/issues/2#issuecomment-21
    A elsewhere


2026-01-02  A crash  5 messages  g:1
  ▌ 2026-01-08  U  g:15
    https://github.com/o/r/issues/1#issuecomment-15
    A fourth
  ▌ 2026-01-06  U  g:13
    https://github.com/o/r/issues/1#issuecomment-13
    A thrice
  ▌ 2026-01-05  U  g:12
    https://github.com/o/r/issues/1#issuecomment-12
    A twice
  [+1 more: spigot search A --thread g:1 --sort new]

${read.message}`,
    },
  },
  {
    name: "messages by bots on request",
    argv: ["search", "A", "--messages", "--sort", "new", "--bots", "--in", "g"],
    expect: {
      out: `6 messages in 2 threads · showing 4 in 2 threads · newest first · in g · bots included

2026-01-03  Other  1 message  g:2
  ▌ 2026-01-09  U  g:21
    https://github.com/o/r/issues/2#issuecomment-21
    A elsewhere


2026-01-02  A crash  5 messages  g:1
  ▌ 2026-01-08  U  g:15
    https://github.com/o/r/issues/1#issuecomment-15
    A fourth
  ▌ 2026-01-07  R  g:14
    https://github.com/o/r/issues/1#issuecomment-14
    A by a bot
  ▌ 2026-01-06  U  g:13
    https://github.com/o/r/issues/1#issuecomment-13
    A thrice
  [+2 more: spigot search A --thread g:1 --sort new --bots]

${read.message}`,
    },
  },
  {
    name: "messages in one thread",
    argv: ["search", "A", "--thread", "g:1", "--sort", "new", "-n", "2"],
    expect: {
      out: `4 messages in 1 thread · showing 2 in 1 thread · newest first

2026-01-02  A crash  5 messages  g:1
  ▌ 2026-01-08  U  g:15
    https://github.com/o/r/issues/1#issuecomment-15
    A fourth
  ▌ 2026-01-06  U  g:13
    https://github.com/o/r/issues/1#issuecomment-13
    A thrice
  [+2 more: raise -n]

${read.message}`,
    },
  },
  {
    name: "messages in a thread with a string id",
    argv: ["search", "A", "--thread", "z:304/B C", "--sort", "new"],
    expect: {
      out: `2 messages in 1 thread · showing 2 in 1 thread · newest first

2026-01-10  S  A topic  3 messages  'z:304/B C'
  ▌ 2026-01-11  V  z:31
    A chat
  ▌ 2026-01-10  V  z:32
    A first

${read.message}`,
    },
  },
  {
    name: "threads and messages together, half as many of each",
    argv: ["search", "A", "--in", "g", "--sort", "new"],
    expect: {
      out: `2 threads · showing 2 · newest first · in g

2026-01-03  Other  1 message  g:2
  https://github.com/o/r/issues/2
  Mentions A here.


2026-01-02  A crash  5 messages  g:1
  https://github.com/o/r/issues/1


5 messages in 2 threads · showing 4 in 2 threads · newest first · in g

2026-01-03  Other  1 message  g:2
  ▌ 2026-01-09  U  g:21
    https://github.com/o/r/issues/2#issuecomment-21
    A elsewhere


2026-01-02  A crash  5 messages  g:1
  ▌ 2026-01-08  U  g:15
    https://github.com/o/r/issues/1#issuecomment-15
    A fourth
  ▌ 2026-01-06  U  g:13
    https://github.com/o/r/issues/1#issuecomment-13
    A thrice
  ▌ 2026-01-05  U  g:12
    https://github.com/o/r/issues/1#issuecomment-12
    A twice
  [+1 more: spigot search A --thread g:1 --sort new]

${read.thread}
${read.message}`,
    },
  },
  {
    name: "both flags search both",
    argv: ["search", "Q", "--threads", "--messages"],
    expect: {
      out: `no threads match · most messages first


no messages match · most replies first`,
    },
  },
  {
    name: "a terminal gets color, links, and lines wrapped to its width",
    argv: ["search", "A", "--threads", "--in", "g"],
    term: { color: true, links: true, width: 24 },
    expect: {
      out: `${t.dim("2 threads · showing 2 · most messages first · in g")}

${t.dim("2026-01-02")}  ${osc("https://github.com/o/r/issues/1", "A crash")}
    ${t.dim("5 messages")}  ${t.dim("g:1")}


${t.dim("2026-01-03")}  ${osc("https://github.com/o/r/issues/2", "Other")}
    ${t.dim("1 message")}  ${t.dim("g:2")}
  Mentions ${t.primary("A")} here.

${t.dim(read.thread)}`,
    },
  },
  {
    name: "a thread with a link and the command for the next page",
    argv: ["thread", "g:1", "-n", "2"],
    expect: {
      out: `g:1  U  2026-01-02 00:00  5 messages
A crash
https://github.com/o/r/issues/1

It fails.

showing 1–2 of 5 messages

▌ 11  U  2026-01-04 00:00
A again

▌ 12  U  2026-01-05 00:00
A twice

… 3 more: spigot thread g:1 --after 12 -n 2`,
    },
  },
  {
    name: "the next page of a thread",
    argv: ["thread", "g:1", "-n", "2", "--after", "12"],
    expect: {
      out: `g:1  U  2026-01-02 00:00  5 messages
A crash
https://github.com/o/r/issues/1

It fails.

showing 3–4 of 5 messages

▌ 13  U  2026-01-06 00:00
A thrice

▌ 14  R  2026-01-07 00:00
A by a bot

… 1 more: spigot thread g:1 --after 14 -n 2`,
    },
  },
  {
    name: "a message in a flat thread, then the messages after it",
    argv: ["message", "g:12", "--cap", "3"],
    expect: {
      out: `g:1  A crash
g:12  U  2026-01-05 00:00
https://github.com/o/r/issues/1#issuecomment-12
A t… [+4 chars]

showing 1–3 of 3 later messages

▌ 13  U  2026-01-06 00:00
A t… [+5 chars]

▌ 14  R  2026-01-07 00:00
A b… [+7 chars]

▌ 15  U  2026-01-08 00:00
A f… [+5 chars]`,
    },
  },
  {
    name: "a topic with a string id and no text of its own",
    argv: ["thread", "z:304/B C", "-n", "1"],
    expect: {
      out: `'z:304/B C'  S  2026-01-10 00:00  3 messages
A topic

showing 1–1 of 3 messages

▌ 32  V  2026-01-10 00:00
A first

… 2 more: spigot thread 'z:304/B C' --after 32 -n 1`,
    },
  },
  {
    name: "a nested thread folds deep replies",
    argv: ["thread", "h:1"],
    expect: {
      out: `h:1  2026-01-02 00:00  5 messages
H

A root

showing 1–4 of 4 replies · depth ≤ 3

▌ 2  W  2026-01-03 00:00  3 replies
C

  ▌ 3  W  2026-01-04 00:00  2 replies
  D

    ▌ 4  W  2026-01-05 00:00  1 reply
    E
      [1 reply: spigot message h:4]

▌ 6  W  2026-01-07 00:00  reply to 99, not held
G`,
    },
  },
  {
    name: "a nested message under the messages it answers",
    argv: ["message", "h:4"],
    expect: {
      out: `h:1  H
↳ 2  W: C
↳ 3  W: D
h:4  W  2026-01-05 00:00  1 reply
E

showing 1–1 of 1 reply · depth ≤ 3

▌ 5  W  2026-01-06 00:00
F`,
    },
  },
  {
    name: "a search across index files",
    argv: ["search", "A", "--in", "g,h"],
    expect: {
      error: `a search reads one index file, but these sources live in 2: g in ${Config.index(dir)}; h in ${path.join(dir, "h.sqlite")}; search them separately`,
    },
  },
  {
    name: "a query on a thread column leaves messages out",
    argv: ["search", "title:crash"],
    expect: {
      out: `1 thread · showing 1 · most messages first

2026-01-02  A crash  5 messages  g:1
  https://github.com/o/r/issues/1

${read.thread}`,
    },
  },
  {
    name: "a query on a thread column fails for messages asked for",
    argv: ["search", "title:crash", "--messages"],
    expect: { error: "no such column: title" },
  },
  {
    name: "a thread to search in has no threads to give",
    argv: ["search", "A", "--threads", "--thread", "g:1"],
    expect: { error: "--thread searches messages" },
  },
  {
    name: "a bad query",
    argv: ["search", '"'],
    expect: { error: 'bad FTS5 query "\\"": unterminated string; quote words' },
  },
  {
    name: "a thread that is not there",
    argv: ["thread", "g:99"],
    expect: { error: "no thread 99" },
  },
  {
    name: "a cursor that is not in the thread",
    argv: ["thread", "g:1", "--after", "21"],
    expect: { error: "21 is not a visible reply here" },
  },
  {
    name: "a source the config does not have",
    argv: ["thread", "q:1"],
    expect: { error: "no source named q" },
  },
  {
    name: "a ref without an id",
    argv: ["message", "g"],
    expect: { error: "expected <source>:<id>" },
  },
];

// Bun cannot set process.exitCode back to undefined, so a failure is caught
// at Shared.fail before it would set the code for every later test.
Testing.each("read", tests, async (it) => {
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
    config,
    clock: run.clock,
    run,
    tty: false,
    term: it.term ?? Render.plain,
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
