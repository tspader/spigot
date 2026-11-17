import { z } from "zod";
import { Fail } from "../fail";
import { Http } from "../http";
import type { Source } from "../source";

export namespace Api {
  export type Ctx = Pick<Source.Ctx, "http" | "clock">;

  export const Conversation = z.object({
    id: z.string(),
    name: z.string(),
    memberNames: z.array(z.string()),
    lastMessageAt: z.iso.datetime(),
  });
  export type Conversation = z.infer<typeof Conversation>;

  export const Message = z.object({
    id: z.number().int(),
    conversationId: z.string(),
    sender: z.string(),
    senderName: z.string().nullable(),
    text: z.string(),
    createdAt: z.iso.datetime(),
    isFromMe: z.boolean(),
  });
  export type Message = z.infer<typeof Message>;

  async function get<T>(ctx: Ctx, url: string, schema: z.ZodType<T>) {
    const result = schema.safeParse(
      await Http.json(ctx.clock, ctx.http, { url }),
    );
    if (result.success) return result.data;
    throw new Fail.Error("bad-response", {
      url,
      reason: z.prettifyError(result.error),
    });
  }

  const Conversations = z.array(z.looseObject(Conversation.shape));

  const Messages = z.array(z.looseObject(Message.shape));

  export const conversations = (
    ctx: Ctx,
    url: string,
  ): Promise<Conversation[]> =>
    get(ctx, `${url}/api/conversations`, Conversations);

  export type Query = {
    conversation: string;
    before: number | null;
    count: number;
  };

  export function messages(
    ctx: Ctx,
    url: string,
    q: Query,
  ): Promise<Message[]> {
    const params = new URLSearchParams({
      limit: String(q.count),
      ...(q.before === null ? {} : { before: String(q.before) }),
    });
    const route = `/api/conversations/${encodeURIComponent(q.conversation)}/messages`;
    return get(ctx, `${url}${route}?${params}`, Messages);
  }
}
