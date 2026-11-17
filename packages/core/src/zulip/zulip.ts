import { z } from "zod";
import { Keep } from "../keep";
import { Provider } from "../provider";
import { State } from "../state";
import type { Store } from "../store";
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

  const blank = (text: string) => (text === "" ? null : text);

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
          text: blank(m.content),
        },
      ],
    };
  };

  // null is a payload left out by the streams filter.
  type Reader = (body: unknown) => Store.Batch | string | null;

  const reader =
    <T>(schema: z.ZodType<T>, rows: (value: T) => Store.Batch | null): Reader =>
    (body) => {
      const result = schema.safeParse(body);
      return result.success ? rows(result.data) : z.prettifyError(result.error);
    };

  const readers = (streams?: string[]): Record<string, Reader> => ({
    member: reader(Api.User, (u) => ({
      authors: [{ id: u.user_id, name: u.full_name, bot: u.is_bot ? 1 : 0 }],
    })),
    message: reader(Api.Message, (m) =>
      streams === undefined || streams.includes(m.display_recipient)
        ? rows(m)
        : null,
    ),
  });

  export type Read = { batch: Store.Rows; keep: Keep.Entry[]; bad: Keep.Bad[] };

  export function read(entries: Keep.Entry[], streams?: string[]): Read {
    const out: Read = {
      batch: { containers: [], authors: [], threads: [], messages: [] },
      keep: [],
      bad: [],
    };
    const by = readers(streams);
    for (const entry of entries) {
      const got = (by[entry.kind] ?? (() => "unknown kind"))(entry.body);
      if (got === null) continue;
      out.keep.push(entry);
      if (typeof got === "string")
        out.bad.push({ kind: entry.kind, id: entry.id, reason: got });
      else {
        out.batch.containers.push(...(got.containers ?? []));
        out.batch.authors.push(...(got.authors ?? []));
        out.batch.threads.push(...(got.threads ?? []));
        out.batch.messages.push(...(got.messages ?? []));
      }
    }
    return out;
  }

  const anchor = "anchor";

  const Anchor = z.number().int().nonnegative();

  const held = (ctx: Provider.Ctx<Config>): number => {
    const text = State.get(ctx.db, anchor);
    return text === null ? 0 : Anchor.parse(JSON.parse(text));
  };

  export const provider = (o: Options = defaults): Provider.Provider<Config> =>
    Provider.define({
      name: "zulip",
      config: Config,
      pace: { gap: 1000, keep: 0.2 },

      // Users go first so the index keeps their rows over the thinner ones
      // each message carries for its sender. "member" sorts before
      // "message", so a replay keeps the same order.
      async run(ctx) {
        const { streams } = ctx.config;
        const users = read(await Api.users(ctx.http, ctx.config), streams);
        ctx.emit(users.batch);
        Keep.put(ctx.db, users.keep, users.bad);
        const state = { anchor: held(ctx), last: false };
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
          const { batch, keep, bad } = read(page.entries, streams);
          ctx.emit(batch);
          ctx.db.transaction(() => {
            Keep.put(ctx.db, keep, bad);
            State.set(ctx.db, anchor, JSON.stringify(state.anchor));
          })();
        }
      },

      async replay(ctx) {
        for (const entries of Keep.pages(ctx.db, o.chunk)) {
          const { batch, bad } = read(entries, ctx.config.streams);
          ctx.emit(batch);
          Keep.mark(ctx.db, entries, bad);
        }
      },

      link: (config, at) => {
        const id = String(at.thread);
        const cut = id.indexOf("/");
        const topic = `#narrow/channel/${id.slice(0, cut)}/topic/${encode(id.slice(cut + 1))}`;
        return `${Api.base(config.site)}/${topic}${at.message === undefined ? "" : `/near/${at.message}`}`;
      },
    });
}
