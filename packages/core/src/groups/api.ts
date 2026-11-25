import { z } from "zod";
import { Fail } from "../fail";
import type { Http } from "../http";
import type { Keep } from "../keep";

// Groups has no public api. Its web client asks one endpoint for everything,
// naming a remote procedure and sending its request as a positional array;
// a public group answers without a cookie or a token. The procedures and the
// positions they answer with are read off the web client.
export namespace Api {
  export type At = { site: string; group: string };

  export const base = (site: string) => site.replace(/\/+$/, "");

  export const address = (group: string) => `${group}@googlegroups.com`;

  // Seconds, then nanoseconds when there are any.
  export const Stamp = z.tuple([z.number().int()], z.number().int());
  export type Stamp = z.infer<typeof Stamp>;

  export const ms = (s: Stamp): number =>
    s[0] * 1000 + Math.floor((s[1] ?? 0) / 1_000_000);

  // A topic is [group, id, subject, snippet, last activity, ...]. The list
  // comes newest activity first.
  export const Topic = z.tuple(
    [z.unknown(), z.string(), z.string().nullable(), z.unknown(), Stamp],
    z.unknown(),
  );
  export type Topic = z.infer<typeof Topic>;

  // A person is [name, avatar, ?, account]. Mail from outside Google, a bot's
  // say, has a name and nothing more.
  export const Person = z.tuple([z.string()], z.unknown());
  export type Person = z.infer<typeof Person>;

  // A deleted message keeps its place, its sender left as [] and its body
  // as nothing.
  const Sender = z.union([Person, z.tuple([]).transform(() => null)]);

  // A message's body comes cut into pieces, each [kind, [?, html]].
  export const Piece = z.tuple(
    [z.number().int(), z.tuple([z.unknown(), z.string()], z.unknown())],
    z.unknown(),
  );
  export type Piece = z.infer<typeof Piece>;

  // A message is [[head, body], ...]. Its head is [group, id, [sender, to,
  // cc, ...], ?, ?, subject, snippet, sent, ...] and its body [?, pieces].
  export const Message = z.tuple(
    [
      z.tuple(
        [
          z.tuple(
            [
              z.unknown(),
              z.string(),
              z.tuple([Sender.nullable()], z.unknown()),
              z.unknown(),
              z.unknown(),
              z.unknown(),
              z.unknown(),
              Stamp,
            ],
            z.unknown(),
          ),
          z.tuple([z.unknown(), z.array(Piece)], z.unknown()),
        ],
        z.unknown(),
      ),
    ],
    z.unknown(),
  );
  export type Message = z.infer<typeof Message>;

  // A message says nothing of its topic, so it is kept beside it.
  export const Posted = z.object({ topic: z.string(), message: Message });
  export type Posted = z.infer<typeof Posted>;

  export type Page = {
    topics: { id: string; stamp: number }[];
    next: string | null;
  };

  export type Thread = { stamp: number; entries: Keep.Entry[] };

  const agent = "spigot/0.0.1 (local archive of public Google Groups)";

  const prefix = ")]}'";

  const Reply = z.array(z.array(z.unknown()));

  type Where = { method: string; url: string };

  function parse<T>(schema: z.ZodType<T>, value: unknown, at: Where): T {
    const result = schema.safeParse(value);
    if (result.success) return result.data;
    throw new Fail.Error("bad-response", {
      ...at,
      reason: z.prettifyError(result.error),
    });
  }

  function json(text: string, at: Where): unknown {
    try {
      return JSON.parse(text);
    } catch {
      throw new Fail.Error("bad-response", {
        ...at,
        reason: "the answer is not json",
      });
    }
  }

  // The answer is a list of frames. The one for the procedure holds its
  // answer as json in a string, or, when it is refused, null and a status.
  async function call<T>(
    http: Http.Client,
    at: At,
    rpc: string,
    request: unknown[],
    schema: z.ZodType<T>,
  ): Promise<T> {
    const url = `${base(at.site)}/_/GroupsFrontendUi/data/batchexecute?rpcids=${rpc}`;
    const where = { method: "POST", url };
    const frames = parse(
      Reply,
      await http.json({
        url,
        headers: {
          "content-type": "application/x-www-form-urlencoded;charset=UTF-8",
          "user-agent": agent,
        },
        body: new URLSearchParams({
          "f.req": JSON.stringify([
            [[rpc, JSON.stringify(request), null, "generic"]],
          ]),
        }).toString(),
        prefix,
      }),
      where,
    );
    const frame = frames.find((f) => f[0] === "wrb.fr" && f[1] === rpc);
    if (frame === undefined)
      throw new Fail.Error("bad-response", {
        ...where,
        reason: `no answer for ${rpc}`,
      });
    if (typeof frame[2] !== "string")
      throw new Fail.Error("bad-response", {
        ...where,
        reason: `${rpc} was refused with status ${JSON.stringify(frame[5] ?? null)}`,
      });
    return parse(schema, json(frame[2], where), where);
  }

  // The crawl checks only what it steers by; the rest is read from what was kept.
  const Row = z.tuple(
    [z.unknown(), z.string(), z.unknown(), z.unknown(), Stamp],
    z.unknown(),
  );

  const Listed = z.tuple([Row], z.unknown());

  // [group, total, topics, next]; the last page has no next, and a group
  // with no topics has no topics either.
  const Topics = z.tuple(
    [z.unknown(), z.unknown(), z.array(Listed).nullish(), z.string().nullish()],
    z.unknown(),
  );

  const Head = z.tuple([z.unknown(), z.string()], z.unknown());

  const Said = z.tuple([z.tuple([Head], z.unknown())], z.unknown());

  // [group, topic, messages, next], the messages oldest first.
  const Messages = z.tuple(
    [z.unknown(), Row, z.array(Said).nullish(), z.string().nullish()],
    z.unknown(),
  );

  const next = (token: string | null | undefined) =>
    token === undefined || token === null || token === "" ? null : token;

  export async function topics(
    http: Http.Client,
    at: At,
    q: { count: number; token: string | null },
  ): Promise<Page> {
    const got = await call(
      http,
      at,
      "Dq0xse",
      [address(at.group), q.count, q.token ?? "", [], 2],
      Topics,
    );
    return {
      topics: (got[2] ?? []).map(([t]) => ({ id: t[1], stamp: ms(t[4]) })),
      next: next(got[3]),
    };
  }

  // A topic with all of its messages, however many pages that takes. The
  // topic comes again with each page; the first is the one kept.
  export async function thread(
    http: Http.Client,
    at: At,
    topic: string,
    count: number,
  ): Promise<Thread> {
    const ask = (token: string | null) =>
      call(
        http,
        at,
        "H08Fi",
        [address(at.group), topic, count, token, null, 2],
        Messages,
      );
    const first = await ask(null);
    const state = { page: first, messages: [...(first[2] ?? [])] };
    while (next(state.page[3]) !== null) {
      state.page = await ask(next(state.page[3]));
      state.messages.push(...(state.page[2] ?? []));
    }
    return {
      stamp: ms(first[1][4]),
      entries: [
        { kind: "topic", id: topic, body: first[1] },
        ...state.messages.map((message) => ({
          kind: "message",
          id: `${topic}/${message[0][0][1]}`,
          body: { topic, message },
        })),
      ],
    };
  }
}
