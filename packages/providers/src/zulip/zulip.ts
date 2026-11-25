import { z } from "zod";
import { Keep, Provider, State, type Store } from "@spigot/core/sdk";
import { Api } from "./api";

export namespace Zulip {
  export const Config = z
    .strictObject({
      site: z.url(),
      email: z.string().min(1).optional(),
      key: z.string().min(1).optional(),
      streams: z.array(z.string().min(1)).min(1).optional(),
    })
    .refine((c) => (c.email === undefined) === (c.key === undefined), {
      message: "email and key go together",
    });
  export type Config = z.infer<typeof Config>;

  export type Options = { page: number; chunk: number };

  export const defaults: Options = { page: 1000, chunk: 1000 };

  // Resolving a topic renames it with this prefix; it is still one thread.
  export const thread = (stream: number, topic: string): string =>
    `${stream}/${topic.replace(/^✔ /, "")}`;

  const hashed: Record<string, string> = {
    "%": ".",
    "(": ".28",
    ")": ".29",
    ".": ".2E",
  };

  // Zulip's fragment encoding, which hides percent escapes from browsers
  // that decode the hash themselves.
  export const encode = (text: string): string =>
    encodeURIComponent(text).replace(/[%().]/g, (c) => hashed[c]!);

  const rows = (m: Api.Message): Store.Batch => {
    const id = thread(m.stream_id, m.subject);
    return {
      containers: [{ id: m.stream_id, name: m.display_recipient }],
      authors: [{ id: m.sender_id, name: m.sender_full_name, bot: 0 }],
      threads: [
        {
          id,
          container: m.stream_id,
          author: null,
          time: null,
          title: m.subject,
          text: null,
          link: null,
        },
      ],
      messages: [
        {
          id: m.id,
          thread: id,
          parent: null,
          author: m.sender_id,
          time: m.timestamp * 1000,
          text: Provider.blank(m.content),
        },
      ],
    };
  };

  // A message outside the streams filter is left out: neither emitted nor kept.
  const readers = (streams?: string[]): Record<string, Keep.Reader> => ({
    member: Keep.reader(Api.User, (u) => ({
      authors: [{ id: u.user_id, name: u.full_name, bot: u.is_bot ? 1 : 0 }],
    })),
    message: Keep.reader(Api.Message, (m) =>
      streams === undefined || streams.includes(m.display_recipient)
        ? rows(m)
        : null,
    ),
  });

  const anchor = "anchor";

  const Anchor = z.number().int().nonnegative();

  export const provider = (o: Options = defaults): Provider.Provider<Config> =>
    Provider.define({
      name: "zulip",
      config: Config,
      pace: { gap: 1000, keep: 0.2 },

      // Users go first so the index keeps their rows over the thinner ones
      // each message carries for its sender. "member" sorts before
      // "message", so a replay keeps the same order.
      async run(ctx) {
        const read = readers(ctx.config.streams);
        Keep.save(ctx, read, await Api.users(ctx.http, ctx.config));
        const state = {
          anchor: State.read(ctx.db, anchor, Anchor) ?? 0,
          last: false,
        };
        while (!state.last && !ctx.signal.aborted) {
          const page = await Api.messages(ctx.http, ctx.config, {
            anchor: state.anchor,
            count: o.page,
          });
          state.anchor = page.entries.reduce(
            (top, entry) => Math.max(top, entry.id),
            state.anchor,
          );
          state.last = page.last || page.entries.length === 0;
          Keep.save(ctx, read, page.entries, () =>
            State.write(ctx.db, anchor, state.anchor),
          );
        }
      },

      async replay(ctx) {
        Keep.replay(ctx, readers(ctx.config.streams), o.chunk);
      },

      link: (config, at) => {
        const id = String(at.thread);
        const cut = id.indexOf("/");
        const topic = `#narrow/channel/${id.slice(0, cut)}/topic/${encode(id.slice(cut + 1))}`;
        return `${Api.base(config.site)}/${topic}${at.message === undefined ? "" : `/near/${at.message}`}`;
      },
    });
}
