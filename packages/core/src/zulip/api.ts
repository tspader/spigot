import { z } from "zod";
import { Fail } from "../fail";
import type { Http } from "../http";
import type { Keep } from "../keep";

export namespace Api {
  export type At = { site: string; email?: string; key?: string };

  export const User = z.object({
    user_id: z.number().int(),
    full_name: z.string(),
    is_bot: z.boolean(),
  });
  export type User = z.infer<typeof User>;

  export const Message = z.object({
    id: z.number().int(),
    sender_id: z.number().int(),
    sender_full_name: z.string(),
    timestamp: z.number().int(),
    content: z.string(),
    stream_id: z.number().int(),
    display_recipient: z.string(),
    subject: z.string(),
  });
  export type Message = z.infer<typeof Message>;

  export type Entry = Keep.Entry & { id: number };

  export type Query = { anchor: number; count: number };

  export type Page = { entries: Entry[]; last: boolean };

  const agent = "spigot/0.0.1 (local archive of public Zulip channels)";

  export const base = (site: string) => site.replace(/\/+$/, "");

  type Mode = {
    root: string;
    channels: string;
    headers: Record<string, string>;
  };

  // Anonymous access goes through the web client's routes, and the server
  // answers a message query only if its narrow asks for web-public channels.
  const mode = (at: At): Mode =>
    at.email === undefined || at.key === undefined
      ? {
          root: "/json",
          channels: "web-public",
          headers: { "user-agent": agent },
        }
      : {
          root: "/api/v1",
          channels: "public",
          headers: {
            "user-agent": agent,
            authorization: `Basic ${Buffer.from(`${at.email}:${at.key}`).toString("base64")}`,
          },
        };

  async function get<T>(
    http: Http.Client,
    at: At,
    route: string,
    schema: z.ZodType<T>,
  ): Promise<T> {
    const m = mode(at);
    const url = `${base(at.site)}${m.root}${route}`;
    const result = schema.safeParse(
      await http.json({ url, headers: m.headers }),
    );
    if (result.success) return result.data;
    throw new Fail.Error("bad-response", {
      method: "GET",
      url,
      reason: z.prettifyError(result.error),
    });
  }

  const Users = z.object({
    members: z.array(z.looseObject({ user_id: z.number().int() })),
  });

  const Messages = z.object({
    messages: z.array(z.looseObject({ id: z.number().int() })),
    found_newest: z.boolean(),
  });

  export const users = async (http: Http.Client, at: At): Promise<Entry[]> =>
    (await get(http, at, "/users", Users)).members.map((body) => ({
      kind: "member",
      id: body.user_id,
      body,
    }));

  export async function messages(
    http: Http.Client,
    at: At,
    q: Query,
  ): Promise<Page> {
    const params = new URLSearchParams({
      anchor: String(q.anchor),
      include_anchor: "false",
      num_before: "0",
      num_after: String(q.count),
      narrow: JSON.stringify([
        { operator: "channels", operand: mode(at).channels },
      ]),
      apply_markdown: "false",
    });
    const got = await get(http, at, `/messages?${params}`, Messages);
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
