import { z } from "zod";
import { Fail, Http, type Keep } from "@spigot/core/sdk";

export namespace Api {
  export type At = { site: string; group: string };

  export const base = (site: string) => site.replace(/\/+$/, "");

  export const address = (group: string) => `${group}@googlegroups.com`;

  export const Stamp = z.tuple([z.number().int()], z.number().int());
  export type Stamp = z.infer<typeof Stamp>;

  export const ms = (s: Stamp): number =>
    s[0] * 1000 + Math.floor((s[1] ?? 0) / 1_000_000);

  export const Topic = z.tuple(
    [z.unknown(), z.string(), z.string().nullable(), z.unknown(), Stamp],
    z.unknown(),
  );
  export type Topic = z.infer<typeof Topic>;

  export const Person = z.tuple([z.string()], z.unknown());
  export type Person = z.infer<typeof Person>;

  const Sender = z.union([Person, z.tuple([]).transform(() => null)]);

  export const Piece = z.tuple(
    [z.number().int(), z.tuple([z.unknown(), z.string()], z.unknown())],
    z.unknown(),
  );
  export type Piece = z.infer<typeof Piece>;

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

  const bad = (request: Http.Request, reason: string) =>
    new Fail.Error("bad-response", {
      method: Http.method(request),
      url: request.url,
      reason,
    });

  function json(text: string, request: Http.Request): unknown {
    try {
      return JSON.parse(text);
    } catch {
      throw bad(request, "the answer is not json");
    }
  }

  async function call<T>(
    http: Http.Client,
    at: At,
    rpc: string,
    args: unknown[],
    schema: z.ZodType<T>,
  ): Promise<T> {
    const request: Http.Request = {
      url: `${base(at.site)}/_/GroupsFrontendUi/data/batchexecute?rpcids=${rpc}`,
      headers: {
        "content-type": "application/x-www-form-urlencoded;charset=UTF-8",
        "user-agent": agent,
      },
      body: new URLSearchParams({
        "f.req": JSON.stringify([
          [[rpc, JSON.stringify(args), null, "generic"]],
        ]),
      }).toString(),
      prefix,
    };
    const frames = await http.read(request, Reply);
    const frame = frames.find((f) => f[0] === "wrb.fr" && f[1] === rpc);
    if (frame === undefined) throw bad(request, `no answer for ${rpc}`);
    if (typeof frame[2] !== "string")
      throw bad(
        request,
        `${rpc} was refused with status ${JSON.stringify(frame[5] ?? null)}`,
      );
    return Http.shaped(schema, json(frame[2], request), request);
  }

  const Row = z.tuple(
    [z.unknown(), z.string(), z.unknown(), z.unknown(), Stamp],
    z.unknown(),
  );

  const Listed = z.tuple([Row], z.unknown());

  const Topics = z.tuple(
    [z.unknown(), z.unknown(), z.array(Listed).nullish(), z.string().nullish()],
    z.unknown(),
  );

  const Head = z.tuple([z.unknown(), z.string()], z.unknown());

  const Said = z.tuple([z.tuple([Head], z.unknown())], z.unknown());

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
