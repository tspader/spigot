import { expect } from "bun:test";
import type { Database } from "bun:sqlite";
import type { Api } from "../src/imessage/api";
import { Imessage } from "../src/imessage/imessage";
import { Keep } from "@spigot/core/keep";
import type { Provider } from "@spigot/core/provider";
import { Store } from "@spigot/core/store";
import { Testing } from "@spigot/core/testing";
import { Fake } from "./testing";

const { thread, message, epoch } = Testing;

const time = (secs: number) => epoch + secs * 1000;

const at = (secs: number) => new Date(time(secs)).toISOString();

const chat = (id: string, secs: number, extra = {}): Api.Conversation => ({
  id,
  name: "T",
  memberNames: ["N"],
  lastMessageAt: at(secs),
  ...extra,
});

const text = (id: number, conversationId = "A", extra = {}): Api.Message => ({
  id,
  conversationId,
  sender: "S",
  senderName: "N",
  text: "C",
  createdAt: at(id),
  isFromMe: false,
  ...extra,
});

const broken = (id: number) => ({ id, conversationId: "A", createdAt: at(id) });

type Plan = {
  name: string;
  held: [string, number][];
  expect: Imessage.Want[];
};

const plans: Plan[] = [
  {
    name: "an unmarked conversation is wanted whole",
    held: [],
    expect: [{ conversation: "A", since: null, upto: time(2) }],
  },
  {
    name: "a conversation active past its mark is wanted since the mark",
    held: [["A", time(1)]],
    expect: [{ conversation: "A", since: time(1), upto: time(2) }],
  },
  {
    name: "a conversation at its mark is not wanted",
    held: [["A", time(2)]],
    expect: [],
  },
  {
    name: "another conversation's mark does not count",
    held: [["B", time(2)]],
    expect: [{ conversation: "A", since: null, upto: time(2) }],
  },
];

Testing.each("Imessage.plan", plans, (it) => {
  expect(Imessage.plan([chat("A", 2)], new Map(it.held))).toEqual(it.expect);
});

type Reading = {
  name: string;
  entries: Keep.Entry[];
  expect: { rows: Partial<Store.Rows>; bad?: [string, Store.Id][] };
};

const said = (body: Api.Message): Keep.Entry => ({
  kind: "message",
  id: body.id,
  body,
});

const talk = (body: Api.Conversation): Keep.Entry => ({
  kind: "conversation",
  id: body.id,
  body,
});

const readings: Reading[] = [
  {
    name: "a conversation becomes a thread under its own id",
    entries: [talk(chat("A", 0))],
    expect: { rows: { threads: [thread({ id: "A", title: "T" })] } },
  },
  {
    name: "an unnamed conversation is titled by its members",
    entries: [talk(chat("A", 0, { name: "", memberNames: ["N", "M"] }))],
    expect: { rows: { threads: [thread({ id: "A", title: "N, M" })] } },
  },
  {
    name: "a conversation with no name and no members has no title",
    entries: [talk(chat("A", 0, { name: "", memberNames: [] }))],
    expect: { rows: { threads: [thread({ id: "A", title: null })] } },
  },
  {
    name: "a message becomes a message and its author, by sender",
    entries: [said(text(1))],
    expect: {
      rows: {
        authors: [{ id: "S", name: "N", bot: 0 }],
        messages: [
          message({
            id: 1,
            thread: "A",
            author: "S",
            time: time(1),
            text: "C",
          }),
        ],
      },
    },
  },
  {
    name: "a sender without a contact goes by their handle",
    entries: [said(text(1, "A", { senderName: null }))],
    expect: { rows: { authors: [{ id: "S", name: "S", bot: 0 }] } },
  },
  {
    name: "my own messages share one author",
    entries: [said(text(1, "A", { isFromMe: true, sender: "" }))],
    expect: {
      rows: {
        authors: [{ id: "me", name: "me", bot: 0 }],
        messages: [
          message({
            id: 1,
            thread: "A",
            author: "me",
            time: time(1),
            text: "C",
          }),
        ],
      },
    },
  },
  {
    name: "an empty message has no text",
    entries: [said(text(1, "A", { text: "" }))],
    expect: {
      rows: {
        messages: [message({ id: 1, thread: "A", author: "S", time: time(1) })],
      },
    },
  },
  {
    name: "an unreadable entry is set aside",
    entries: [{ kind: "message", id: 1, body: broken(1) }, said(text(2))],
    expect: {
      rows: {
        messages: [
          message({
            id: 2,
            thread: "A",
            author: "S",
            time: time(2),
            text: "C",
          }),
        ],
      },
      bad: [["message", 1]],
    },
  },
  {
    name: "an unknown kind is set aside",
    entries: [{ kind: "x", id: 1, body: {} }],
    expect: { rows: { threads: [], messages: [] }, bad: [["x", 1]] },
  },
];

Testing.each("Imessage.read", readings, (it) => {
  const { batch, bad } = Keep.read(Imessage.readers, it.entries);
  for (const table of Object.keys(it.expect.rows) as (keyof Store.Rows)[])
    expect(batch[table]).toEqual(it.expect.rows[table]!);
  expect(bad.map((b) => [b.kind, b.id])).toEqual(it.expect.bad ?? []);
});

// A step runs the provider once (or replays it) and checks the requests it
// made, the messages it emitted in order, and the marks it holds after.
// `crash` makes that emit throw, as if the process died there.
type Step = {
  server?: Fake.Imessage;
  replay?: boolean;
  crash?: number;
  expect: {
    hits: string[];
    emitted: Store.Id[];
    marks: [string, number][];
    bad?: [string, Store.Id][];
    titles?: [Store.Id, string | null][];
  };
};

type Crawl = {
  name: string;
  marks?: [string, number][];
  stop?: number;
  server: Fake.Imessage;
  steps: Step[];
};

const crawls: Crawl[] = [
  {
    name: "a first load pages each conversation back to its start and writes it oldest first",
    server: {
      conversations: [chat("A", 5), chat("B", 6)],
      messages: [text(1), text(2), text(3), text(4), text(5), text(6, "B")],
    },
    steps: [
      {
        expect: {
          hits: [
            "conversations",
            "messages A -",
            "messages A 4",
            "messages A 2",
            "messages B -",
          ],
          emitted: [1, 2, 3, 4, 5, 6],
          marks: [
            ["A", time(5)],
            ["B", time(6)],
          ],
          titles: [
            ["A", "T"],
            ["B", "T"],
          ],
        },
      },
    ],
  },
  {
    name: "a second run asks for no messages",
    server: {
      conversations: [chat("A", 2), chat("B", 3)],
      messages: [text(1), text(2), text(3, "B")],
    },
    steps: [
      {
        expect: {
          hits: [
            "conversations",
            "messages A -",
            "messages A 1",
            "messages B -",
          ],
          emitted: [1, 2, 3],
          marks: [
            ["A", time(2)],
            ["B", time(3)],
          ],
        },
      },
      {
        expect: {
          hits: ["conversations"],
          emitted: [],
          marks: [
            ["A", time(2)],
            ["B", time(3)],
          ],
        },
      },
    ],
  },
  {
    name: "new messages in one conversation fetch only it, back to its mark",
    server: {
      conversations: [chat("A", 2), chat("B", 4)],
      messages: [text(1), text(2), text(3, "B"), text(4, "B")],
    },
    steps: [
      {
        expect: {
          hits: [
            "conversations",
            "messages A -",
            "messages A 1",
            "messages B -",
            "messages B 3",
          ],
          emitted: [1, 2, 3, 4],
          marks: [
            ["A", time(2)],
            ["B", time(4)],
          ],
        },
      },
      {
        server: {
          conversations: [chat("A", 2), chat("B", 7)],
          messages: [
            text(1),
            text(2),
            text(3, "B"),
            text(4, "B"),
            text(5, "B"),
            text(6, "B"),
            text(7, "B"),
          ],
        },
        expect: {
          hits: ["conversations", "messages B -", "messages B 6"],
          emitted: [5, 6, 7],
          marks: [
            ["A", time(2)],
            ["B", time(7)],
          ],
        },
      },
    ],
  },
  {
    name: "the message at the mark is not fetched again",
    marks: [["A", time(2)]],
    server: {
      conversations: [chat("A", 4)],
      messages: [text(1), text(2), text(3), text(4)],
    },
    steps: [
      {
        expect: {
          hits: ["conversations", "messages A -", "messages A 3"],
          emitted: [3, 4],
          marks: [["A", time(4)]],
        },
      },
    ],
  },
  {
    name: "activity that brings no message moves the mark, so it is asked about once",
    server: { conversations: [chat("A", 1)], messages: [text(1)] },
    steps: [
      {
        expect: {
          hits: ["conversations", "messages A -"],
          emitted: [1],
          marks: [["A", time(1)]],
        },
      },
      {
        server: { conversations: [chat("A", 2)], messages: [text(1)] },
        expect: {
          hits: ["conversations", "messages A -"],
          emitted: [],
          marks: [["A", time(2)]],
        },
      },
      {
        expect: {
          hits: ["conversations"],
          emitted: [],
          marks: [["A", time(2)]],
        },
      },
    ],
  },
  {
    name: "a conversation whose activity went back is left alone and keeps its mark",
    marks: [["A", time(5)]],
    server: { conversations: [chat("A", 3)], messages: [text(1)] },
    steps: [
      {
        expect: {
          hits: ["conversations"],
          emitted: [],
          marks: [["A", time(5)]],
        },
      },
    ],
  },
  {
    name: "a run stopped between conversations finishes the one it is in and resumes at the next",
    stop: 2,
    server: {
      conversations: [chat("A", 3), chat("B", 5)],
      messages: [text(1), text(2), text(3), text(4, "B"), text(5, "B")],
    },
    steps: [
      {
        expect: {
          hits: ["conversations", "messages A -", "messages A 2"],
          emitted: [1, 2, 3],
          marks: [["A", time(3)]],
        },
      },
      {
        expect: {
          hits: ["conversations", "messages B -", "messages B 4"],
          emitted: [4, 5],
          marks: [
            ["A", time(3)],
            ["B", time(5)],
          ],
        },
      },
    ],
  },
  {
    name: "a conversation cut short before its last chunk is kept keeps its old mark",
    server: {
      conversations: [chat("A", 3)],
      messages: [text(1), text(2), text(3)],
    },
    steps: [
      {
        crash: 3,
        expect: {
          hits: ["conversations", "messages A -", "messages A 2"],
          emitted: [1, 2],
          marks: [],
        },
      },
      {
        expect: {
          hits: ["conversations", "messages A -", "messages A 2"],
          emitted: [1, 2, 3],
          marks: [["A", time(3)]],
        },
      },
    ],
  },
  {
    name: "an unreadable message is kept and set aside, and the mark still covers it",
    server: {
      conversations: [chat("A", 3)],
      messages: [text(1), broken(2), text(3)],
    },
    steps: [
      {
        expect: {
          hits: ["conversations", "messages A -", "messages A 2"],
          emitted: [1, 3],
          marks: [["A", time(3)]],
          bad: [["message", 2]],
        },
      },
      {
        expect: {
          hits: ["conversations"],
          emitted: [],
          marks: [["A", time(3)]],
          bad: [["message", 2]],
        },
      },
    ],
  },
  {
    name: "replay rederives the rows from the latest payloads kept, fetching nothing",
    server: {
      conversations: [chat("A", 2)],
      messages: [text(1), broken(2)],
    },
    steps: [
      {
        expect: {
          hits: ["conversations", "messages A -", "messages A 1"],
          emitted: [1],
          marks: [["A", time(2)]],
          bad: [["message", 2]],
          titles: [["A", "T"]],
        },
      },
      {
        server: {
          conversations: [chat("A", 2, { name: "R" })],
          messages: [text(1), broken(2)],
        },
        expect: {
          hits: ["conversations"],
          emitted: [],
          marks: [["A", time(2)]],
          bad: [["message", 2]],
          titles: [["A", "T"]],
        },
      },
      {
        replay: true,
        expect: {
          hits: [],
          emitted: [1],
          marks: [["A", time(2)]],
          bad: [["message", 2]],
          titles: [["A", "R"]],
        },
      },
    ],
  },
];

class Crash extends Error {}

const crashing = <C>(ctx: Provider.Ctx<C>, at: number): Provider.Ctx<C> => {
  const state = { n: 0 };
  return {
    ...ctx,
    emit: (batch) => {
      state.n += 1;
      if (state.n === at) throw new Crash();
      ctx.emit(batch);
    },
  };
};

function seed(db: Database, marks: [string, number][]): void {
  db.exec(Imessage.tables);
  for (const [conversation, time] of marks)
    db.query<unknown, [string, number]>(
      "insert into marks (conversation, time) values (?, ?)",
    ).run(conversation, time);
}

const held = (db: Database) =>
  db
    .query<
      [string, number],
      []
    >("select conversation, time from marks order by conversation")
    .values();

Testing.each("Imessage.provider", crawls, async (it) => {
  const state: Fake.Imessage = { ...it.server };
  const fake = Fake.imessage(state);
  const provider = Imessage.provider({ page: 2, chunk: 2 });
  const b = Testing.bench(provider, { url: fake.url }, { stop: it.stop });
  if (it.marks !== undefined) seed(b.ctx.db, it.marks);
  try {
    for (const step of it.steps) {
      Object.assign(state, step.server);
      const d = Testing.deps();
      const ctx = b.ctx.signal.aborted
        ? { ...b.ctx, http: Testing.client(provider.pace, d), signal: d.signal }
        : b.ctx;
      const from = b.emitted.length;
      if (step.replay) {
        Store.clear(b.at);
        await provider.replay!(ctx);
      } else if (step.crash !== undefined) {
        const got = await Testing.outcome(
          () => provider.run(crashing(ctx, step.crash!)),
          Crash,
        );
        expect(got.error).toBeInstanceOf(Crash);
      } else await provider.run(ctx);
      expect({
        hits: fake.hits.splice(0),
        emitted: b.emitted
          .slice(from)
          .flatMap((batch) => batch.messages ?? [])
          .map((m) => m.id),
        marks: held(b.ctx.db),
        bad: Keep.bad(b.ctx.db).map((x) => [x.kind, x.id]),
        ...(step.expect.titles === undefined
          ? {}
          : {
              titles: Testing.dump(b.at).threads.map((t) => [t.id, t.title]),
            }),
      }).toEqual({ bad: [], ...step.expect });
    }
  } finally {
    fake.stop();
  }
});
