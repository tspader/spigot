import { z } from "zod";
import { Fail } from "../fail";
import type { Http } from "../http";

export namespace Api {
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

  // The crawl checks only what it steers by; the rest is read from what was kept.
  export const Listed = z.looseObject({
    id: z.string(),
    lastMessageAt: z.iso.datetime(),
  });
  export type Listed = z.infer<typeof Listed>;

  export const Paged = z.looseObject({
    id: z.number().int(),
    createdAt: z.iso.datetime(),
  });
  export type Paged = z.infer<typeof Paged>;

  async function get<T>(
    http: Http.Client,
    url: string,
    schema: z.ZodType<T>,
  ): Promise<T> {
    const result = schema.safeParse(await http.json({ url }));
    if (result.success) return result.data;
    throw new Fail.Error("bad-response", {
      method: "GET",
      url,
      reason: z.prettifyError(result.error),
    });
  }

  export const conversations = (
    http: Http.Client,
    url: string,
  ): Promise<Listed[]> =>
    get(http, `${url}/api/conversations`, z.array(Listed));

  export type Query = {
    conversation: string;
    before: number | null;
    count: number;
  };

  export function messages(
    http: Http.Client,
    url: string,
    q: Query,
  ): Promise<Paged[]> {
    const params = new URLSearchParams({
      limit: String(q.count),
      ...(q.before === null ? {} : { before: String(q.before) }),
    });
    const route = `/api/conversations/${encodeURIComponent(q.conversation)}/messages`;
    return get(http, `${url}${route}?${params}`, z.array(Paged));
  }
}
