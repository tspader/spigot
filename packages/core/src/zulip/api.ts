import { z } from "zod";
import { Fail } from "../fail";
import { Http } from "../http";
import type { Raw } from "../raw";
import type { Source } from "../source";

export namespace Api {
  export type Ctx = Pick<Source.Ctx, "http" | "clock">;

  export type At = { site: string; email?: string; key?: string };

  export const Stream = z.object({
    stream_id: z.number().int(),
    name: z.string(),
  });
  export type Stream = z.infer<typeof Stream>;

  export const User = z.object({
    user_id: z.number().int(),
    full_name: z.string(),
    is_bot: z.boolean(),
  });
  export type User = z.infer<typeof User>;

  export const Topic = z.object({
    name: z.string(),
    max_id: z.number().int(),
  });
  export type Topic = z.infer<typeof Topic>;

  export const Message = z.object({
    id: z.number().int(),
    sender_id: z.number().int(),
    timestamp: z.number().int(),
    content: z.string(),
    stream_id: z.number().int(),
    subject: z.string(),
  });
  export type Message = z.infer<typeof Message>;

  export type Query = {
    stream: number;
    topic?: string;
    anchor: number;
    count: number;
  };

  export type Batch = { entries: Raw.Entry[]; last: boolean };

  const headers = (at: At): Record<string, string> =>
    at.email === undefined || at.key === undefined
      ? {}
      : { authorization: `Basic ${btoa(`${at.email}:${at.key}`)}` };

  async function get<T>(
    ctx: Ctx,
    at: At,
    route: string,
    schema: z.ZodType<T>,
  ): Promise<T> {
    const url = `${at.site}/api/v1${route}`;
    const result = schema.safeParse(
      await Http.json(ctx.clock, ctx.http, { url, headers: headers(at) }),
    );
    if (result.success) return result.data;
    throw new Fail.Error("bad-response", {
      url,
      reason: z.prettifyError(result.error),
    });
  }

  const Streams = z.object({
    streams: z.array(z.looseObject(Stream.shape)),
  });

  const Users = z.object({
    members: z.array(z.looseObject({ user_id: z.number().int() })),
  });

  const Topics = z.object({ topics: z.array(Topic) });

  const Messages = z.object({
    messages: z.array(z.looseObject({ id: z.number().int() })),
    found_newest: z.boolean(),
  });

  export const streams = async (ctx: Ctx, at: At): Promise<Raw.Entry[]> =>
    (await get(ctx, at, "/streams", Streams)).streams.map((body) => ({
      kind: "stream",
      id: body.stream_id,
      body,
    }));

  export const users = async (ctx: Ctx, at: At): Promise<Raw.Entry[]> =>
    (await get(ctx, at, "/users", Users)).members.map((body) => ({
      kind: "user",
      id: body.user_id,
      body,
    }));

  export const topics = async (
    ctx: Ctx,
    at: At,
    stream: number,
  ): Promise<Topic[]> =>
    (await get(ctx, at, `/users/me/${stream}/topics`, Topics)).topics;

  const narrow = (q: Query) =>
    JSON.stringify([
      { operator: "channel", operand: q.stream },
      ...(q.topic === undefined
        ? []
        : [{ operator: "topic", operand: q.topic }]),
    ]);

  export async function messages(ctx: Ctx, at: At, q: Query): Promise<Batch> {
    const params = new URLSearchParams({
      anchor: String(q.anchor),
      include_anchor: "false",
      num_before: "0",
      num_after: String(q.count),
      narrow: narrow(q),
      apply_markdown: "false",
    });
    const got = await get(ctx, at, `/messages?${params}`, Messages);
    return {
      entries: got.messages.map((body) => ({
        kind: "message",
        id: body.id,
        body,
      })),
      last: got.found_newest,
    };
  }
}
