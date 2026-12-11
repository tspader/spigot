import { z } from "zod";
import { Keep, Provider, State, type Store } from "@spigot/core/sdk";
import { Api } from "./api";
import { Text } from "./text";

export namespace Groups {
  export const Config = z.strictObject({
    group: z.string().regex(/^[^\s@/]+$/),
    site: z.url().default("https://groups.google.com"),
  });
  export type Config = z.infer<typeof Config>;

  export type Options = { page: number; messages: number; chunk: number };

  export const defaults: Options = { page: 50, messages: 100, chunk: 1000 };

  export const tables = `
create table if not exists topics (
  id    text primary key,
  stamp integer not null
) without rowid;
`;

  const { blank } = Provider;

  const who = (p: Api.Person): Store.Id =>
    typeof p[3] === "string" && p[3] !== "" ? p[3] : p[0];

  export function text(pieces: Api.Piece[]): string | null {
    const html = (kept: Api.Piece[]) =>
      Text.plain(kept.map((p) => p[1][1]).join(""));
    const shown = html(pieces.filter((p) => p[0] !== 3));
    return blank(shown === "" ? html(pieces) : shown);
  }

  export const readers: Record<string, Keep.Reader> = {
    topic: Keep.reader(Api.Topic, (t) => ({
      threads: [
        {
          id: t[1],
          container: null,
          author: null,
          time: null,
          title: blank(t[2]),
          text: null,
          link: null,
        },
      ],
    })),
    message: Keep.reader(Api.Posted, ({ topic, message }) => {
      const [head, body] = message[0];
      const sender = head[2][0];
      return {
        authors:
          sender === null ? [] : [{ id: who(sender), name: sender[0], bot: 0 }],
        messages: [
          {
            id: `${topic}/${head[1]}`,
            thread: topic,
            parent: null,
            author: sender === null ? null : who(sender),
            time: Api.ms(head[7]),
            text: text(body[1]),
          },
        ],
      };
    }),
  };

  const mark = "mark";

  const Mark = z.number().int();

  export const provider = (o: Options = defaults): Provider.Provider<Config> =>
    Provider.define({
      name: "google-groups",
      config: Config,
      pace: { gap: 1000, keep: 0 },

      async run(ctx) {
        ctx.db.exec(tables);
        const fetched = ctx.db.query<{ stamp: number }, [string]>(
          "select stamp from topics where id = ?",
        );
        const note = ctx.db.query<unknown, [string, number]>(
          "insert or replace into topics (id, stamp) values (?, ?)",
        );
        const floor = State.read(ctx.db, mark, Mark);
        const state = {
          token: null as string | null,
          top: null as number | null,
          more: true,
        };
        while (state.more && !ctx.signal.aborted) {
          const page = await Api.topics(ctx.http, ctx.config, {
            count: o.page,
            token: state.token,
          });
          state.top ??= page.topics[0]?.stamp ?? null;
          for (const topic of page.topics) {
            if (ctx.signal.aborted) return;
            if (fetched.get(topic.id)?.stamp === topic.stamp) continue;
            const thread = await Api.thread(
              ctx.http,
              ctx.config,
              topic.id,
              o.messages,
            );
            Keep.save(ctx, readers, thread.entries, () =>
              note.run(topic.id, thread.stamp),
            );
          }
          const last = page.topics.at(-1);
          state.token = page.next;
          state.more =
            page.next !== null &&
            !(floor !== null && last !== undefined && last.stamp <= floor);
        }
        if (!ctx.signal.aborted && state.top !== null)
          State.write(ctx.db, mark, state.top);
      },

      async replay(ctx) {
        Keep.replay(ctx, readers, o.chunk);
      },

      link: (config, at) => {
        const topic = `${Api.base(config.site)}/g/${config.group}/c/${at.thread}`;
        return at.message === undefined
          ? topic
          : `${topic}/m/${String(at.message).split("/").at(-1)}`;
      },
    });
}
