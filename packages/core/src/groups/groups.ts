import { z } from "zod";
import { Keep } from "../keep";
import { Provider } from "../provider";
import { State } from "../state";
import type { Store } from "../store";
import { Api } from "./api";
import { Text } from "./text";

export namespace Groups {
  export const Config = z.strictObject({
    group: z.string().regex(/^[^\s@/]+$/),
    site: z.url().default("https://groups.google.com"),
  });
  export type Config = z.infer<typeof Config>;

  export type Options = { page: number; messages: number; chunk: number };

  // Groups refuses a list page of 100.
  export const defaults: Options = { page: 50, messages: 100, chunk: 1000 };

  // The last activity each topic had when its messages were fetched.
  export const tables = `
create table if not exists topics (
  id    text primary key,
  stamp integer not null
) without rowid;
`;

  const blank = (text: string | null) =>
    text === null || text === "" ? null : text;

  const who = (p: Api.Person): Store.Id =>
    typeof p[3] === "string" && p[3] !== "" ? p[3] : p[0];

  // Groups cuts a message into what its author wrote (1), the quotes and
  // signatures it shows among that (2), and the quoted tail it folds away
  // (3). The index takes what Groups shows, unless that is nothing, as in a
  // bare forward, when it takes all of it.
  export function text(pieces: Api.Piece[]): string | null {
    const html = (kept: Api.Piece[]) =>
      Text.plain(kept.map((p) => p[1][1]).join(""));
    const shown = html(pieces.filter((p) => p[0] !== 3));
    return blank(shown === "" ? html(pieces) : shown);
  }

  // A topic is a thread, and every message in it, the first one too, is a
  // message. Groups shows no message as answering another.
  const readers: Record<string, Keep.Reader> = {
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

  export type Read = { batch: Store.Rows; bad: Keep.Bad[] };

  export function read(entries: Keep.Entry[]): Read {
    const { batch, bad } = Keep.read(readers, entries);
    return { batch, bad };
  }

  // The mark is the newest activity in the group when the last walk that
  // reached its end began. A walk goes from the newest topic down, fetching
  // each one whose activity moved since it was fetched, and stops at the
  // page that reaches back past the mark, since every topic older than that
  // was fetched by the walk that set it. A walk cut short leaves the mark,
  // so the next one starts again from the top and passes over the topics
  // already fetched.
  const mark = "mark";

  const Mark = z.number().int();

  const held = (ctx: Provider.Ctx<Config>): number | null => {
    const text = State.get(ctx.db, mark);
    return text === null ? null : Mark.parse(JSON.parse(text));
  };

  export const provider = (o: Options = defaults): Provider.Provider<Config> =>
    Provider.define({
      name: "google-groups",
      config: Config,
      // Groups publishes no limit and sends no quota headers.
      pace: { gap: 1000, keep: 0 },

      async run(ctx) {
        ctx.db.exec(tables);
        const fetched = ctx.db.query<{ stamp: number }, [string]>(
          "select stamp from topics where id = ?",
        );
        const note = ctx.db.query<unknown, [string, number]>(
          "insert or replace into topics (id, stamp) values (?, ?)",
        );
        const floor = held(ctx);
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
            const { batch, bad } = read(thread.entries);
            ctx.emit(batch);
            ctx.db.transaction(() => {
              Keep.put(ctx.db, thread.entries, bad);
              note.run(topic.id, thread.stamp);
            })();
          }
          const last = page.topics.at(-1);
          state.token = page.next;
          state.more =
            page.next !== null &&
            !(floor !== null && last !== undefined && last.stamp <= floor);
        }
        if (!ctx.signal.aborted && state.top !== null)
          State.set(ctx.db, mark, JSON.stringify(state.top));
      },

      async replay(ctx) {
        for (const entries of Keep.pages(ctx.db, o.chunk)) {
          const { batch, bad } = read(entries);
          ctx.emit(batch);
          Keep.mark(ctx.db, entries, bad);
        }
      },

      link: (config, at) => {
        const topic = `${Api.base(config.site)}/g/${config.group}/c/${at.thread}`;
        return at.message === undefined
          ? topic
          : `${topic}/m/${String(at.message).split("/").at(-1)}`;
      },
    });
}
