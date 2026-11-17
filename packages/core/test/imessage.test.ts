import { expect } from "bun:test";
import { Id } from "../src/id";
import type { Api } from "../src/imessage/api";
import { Imessage } from "../src/imessage/imessage";
import { Mark } from "../src/mark";
import type { Raw } from "../src/raw";
import type { Store } from "../src/store";
import { Testing } from "./testing";

const { thread, message, epoch } = Testing;

const at = (secs: number) => new Date(epoch + secs * 1000).toISOString();

const chat = (lastMessageAt: string, extra = {}): Api.Conversation => ({
  id: "A",
  name: "T",
  memberNames: ["N"],
  lastMessageAt,
  ...extra,
});

const text = (id: number, extra = {}): Api.Message => ({
  id,
  conversationId: "A",
  sender: "S",
  senderName: "N",
  text: "C",
  createdAt: at(id),
  isFromMe: false,
  ...extra,
});

const A = Imessage.thread("A");

type Plan = {
  name: string;
  held: [string, number][];
  expect: Imessage.Want[];
};

const plans: Plan[] = [
  {
    name: "an unmarked conversation is wanted whole",
    held: [],
    expect: [{ conversation: "A", since: null, upto: epoch + 2000 }],
  },
  {
    name: "a conversation active past its mark is wanted since the mark",
    held: [["A", epoch + 1000]],
    expect: [{ conversation: "A", since: epoch + 1000, upto: epoch + 2000 }],
  },
  {
    name: "a conversation at its mark is not wanted",
    held: [["A", epoch + 2000]],
    expect: [],
  },
];

Testing.each("Imessage.plan", plans, (it) => {
  const marks = new Map(
    it.held.map(([id, mark]) => [Imessage.thread(id), mark]),
  );
  expect(Imessage.plan([chat(at(2))], marks)).toEqual(it.expect);
});

type Normal = {
  name: string;
  entries: Raw.Entry[];
  expect: { rows: Partial<Store.Rows>; bad?: [string, number][] };
};

const said = (body: Api.Message): Raw.Entry => ({
  kind: "message",
  id: body.id,
  body,
});

const talk = (body: Api.Conversation): Raw.Entry => ({
  kind: "conversation",
  id: A,
  body,
});

const normals: Normal[] = [
  {
    name: "a conversation becomes a thread",
    entries: [talk(chat(at(0)))],
    expect: { rows: { threads: [thread({ id: A, title: "T" })] } },
  },
  {
    name: "an unnamed conversation is titled by its members",
    entries: [talk(chat(at(0), { name: "", memberNames: ["N", "M"] }))],
    expect: { rows: { threads: [thread({ id: A, title: "N, M" })] } },
  },
  {
    name: "a message becomes a message and its author",
    entries: [said(text(1))],
    expect: {
      rows: {
        authors: [{ id: Id.hash("S"), name: "N", bot: 0 }],
        messages: [
          message({
            id: 1,
            thread: A,
            author: Id.hash("S"),
            time: epoch + 1000,
            text: "C",
          }),
        ],
      },
    },
  },
  {
    name: "a sender without a contact goes by their handle",
    entries: [said(text(1, { senderName: null }))],
    expect: { rows: { authors: [{ id: Id.hash("S"), name: "S", bot: 0 }] } },
  },
  {
    name: "my own messages share one author",
    entries: [said(text(1, { isFromMe: true, sender: "" }))],
    expect: { rows: { authors: [{ id: Id.hash("me"), name: "me", bot: 0 }] } },
  },
  {
    name: "an unreadable entry is set aside",
    entries: [{ kind: "message", id: 1, body: { id: 1 } }, said(text(2))],
    expect: {
      rows: {
        messages: [
          message({
            id: 2,
            thread: A,
            author: Id.hash("S"),
            time: epoch + 2000,
            text: "C",
          }),
        ],
      },
      bad: [["message", 1]],
    },
  },
];

Testing.each("Imessage normalize", normals, (it) => {
  const { rows, bad } = Imessage.source({
    kind: "imessage",
    url: "http://i",
  }).normalize(Testing.scope(), it.entries);
  for (const table of Object.keys(it.expect.rows) as (keyof Store.Rows)[])
    expect(rows[table]).toEqual(it.expect.rows[table]!);
  expect(bad.map((b) => [b.kind, b.id])).toEqual(it.expect.bad ?? []);
});

type Tail = {
  name: string;
  mark?: number;
  other?: number;
  server: Testing.Imessage;
  expect: { hits: string[]; messages: number[]; mark: number | null };
};

const tails: Tail[] = [
  {
    name: "a new conversation is paged back to its start and yielded oldest first",
    server: {
      conversations: [chat(at(3))],
      messages: [text(1), text(2), text(3)],
    },
    expect: {
      hits: ["conversations", "messages A -", "messages A 2"],
      messages: [1, 2, 3],
      mark: epoch + 3000,
    },
  },
  {
    name: "a marked conversation is paged back to its mark, which is not fetched again",
    mark: epoch + 2000,
    server: {
      conversations: [chat(at(4))],
      messages: [text(1), text(2), text(3), text(4)],
    },
    expect: {
      hits: ["conversations", "messages A -", "messages A 3"],
      messages: [3, 4],
      mark: epoch + 4000,
    },
  },
  {
    name: "activity that brings no message still moves the mark",
    mark: epoch + 1000,
    server: { conversations: [chat(at(2))], messages: [text(1)] },
    expect: {
      hits: ["conversations", "messages A -"],
      messages: [],
      mark: epoch + 2000,
    },
  },
  {
    name: "a conversation at its mark is left alone",
    mark: epoch + 1000,
    server: { conversations: [chat(at(1))], messages: [text(1)] },
    expect: { hits: ["conversations"], messages: [], mark: null },
  },
  {
    name: "another source's mark does not count",
    other: epoch + 1000,
    server: { conversations: [chat(at(1))], messages: [text(1)] },
    expect: {
      hits: ["conversations", "messages A -"],
      messages: [1],
      mark: epoch + 1000,
    },
  },
];

const marks = (value?: number): Mark.Mark[] =>
  value === undefined ? [] : [{ id: A, value }];

Testing.each("Imessage tail", tails, async (it) => {
  const fake = Testing.imessage(it.server);
  const source = Imessage.source(
    { kind: "imessage", url: fake.url },
    { page: 2, chunk: 2 },
  );
  const scope = Testing.scope();
  Mark.set(scope, marks(it.mark));
  Mark.set(Testing.scope({}, "b", scope.db), marks(it.other));
  const pages = await Testing.pages(
    source.tail(Testing.ctx(scope), null),
  ).finally(fake.stop);
  const messages = pages
    .flatMap((page) => page.entries)
    .filter((entry) => entry.kind === "message")
    .map((entry) => entry.id);
  expect({
    hits: fake.hits,
    messages,
    mark: Testing.marked(pages).get(A) ?? null,
  }).toEqual(it.expect);
});
