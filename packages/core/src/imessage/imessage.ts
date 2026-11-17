import type { Database } from "bun:sqlite";
import { z } from "zod";
import { Keep } from "../keep";
import { Provider } from "../provider";
import type { Store } from "../store";
import { Api } from "./api";

export namespace Imessage {
  export const Config = z.strictObject({ url: z.url() });
  export type Config = z.infer<typeof Config>;

  export type Options = { page: number; chunk: number };

  export const defaults: Options = { page: 200, chunk: 5000 };

  export type Want = {
    conversation: string;
    since: number | null;
    upto: number;
  };

  export const plan = (
    conversations: Api.Listed[],
    marks: Map<string, number>,
  ): Want[] =>
    conversations.flatMap((c): Want[] => {
      const upto = Date.parse(c.lastMessageAt);
      const mark = marks.get(c.id);
      if (mark !== undefined && upto <= mark) return [];
      return [{ conversation: c.id, since: mark ?? null, upto }];
    });

  const blank = (text: string) => (text === "" ? null : text);

  const me = "me";

  type Reader = (body: unknown) => Store.Batch | string;

  const reader =
    <T>(schema: z.ZodType<T>, rows: (value: T) => Store.Batch): Reader =>
    (body) => {
      const result = schema.safeParse(body);
      return result.success ? rows(result.data) : z.prettifyError(result.error);
    };

  const readers: Record<string, Reader> = {
    conversation: reader(Api.Conversation, (c) => ({
      threads: [
        {
          id: c.id,
          container: null,
          author: null,
          time: null,
          title: blank(c.name) ?? blank(c.memberNames.join(", ")),
          text: null,
          link: null,
        },
      ],
    })),
    message: reader(Api.Message, (m) => {
      const author = m.isFromMe ? me : m.sender;
      return {
        authors: [
          {
            id: author,
            name: m.isFromMe ? me : (m.senderName ?? m.sender),
            bot: 0,
          },
        ],
        messages: [
          {
            id: m.id,
            thread: m.conversationId,
            parent: null,
            author,
            time: Date.parse(m.createdAt),
            text: blank(m.text),
          },
        ],
      };
    }),
  };

  export type Read = { batch: Store.Rows; bad: Keep.Bad[] };

  export function read(entries: Keep.Entry[]): Read {
    const out: Read = {
      batch: { containers: [], authors: [], threads: [], messages: [] },
      bad: [],
    };
    for (const entry of entries) {
      const got = (readers[entry.kind] ?? (() => "unknown kind"))(entry.body);
      if (typeof got === "string")
        out.bad.push({ kind: entry.kind, id: entry.id, reason: got });
      else {
        out.batch.authors.push(...(got.authors ?? []));
        out.batch.threads.push(...(got.threads ?? []));
        out.batch.messages.push(...(got.messages ?? []));
      }
    }
    return out;
  }

  export const tables = `
create table if not exists marks (
  conversation text primary key,
  time         integer not null
) without rowid;
`;

  type Mark = { conversation: string; time: number };

  const marks = (db: Database): Map<string, number> =>
    new Map(
      db
        .query<Mark, []>("select conversation, time from marks")
        .all()
        .map((m) => [m.conversation, m.time]),
    );

  function advance(db: Database, want: Want): void {
    db.query<unknown, [string, number]>(
      `insert into marks (conversation, time) values (?, ?)
  on conflict (conversation) do update set time = max(time, excluded.time)`,
    ).run(want.conversation, want.upto);
  }

  const chunks = <T>(items: T[], size: number): T[][] =>
    Array.from(
      { length: Math.max(1, Math.ceil(items.length / size)) },
      (_, i) => items.slice(i * size, (i + 1) * size),
    );

  async function fresh(
    ctx: Provider.Ctx<Config>,
    want: Want,
    page: number,
  ): Promise<Keep.Entry[]> {
    const state: {
      before: number | null;
      pages: Api.Paged[][];
      done: boolean;
    } = { before: null, pages: [], done: false };
    while (!state.done) {
      const batch = await Api.messages(ctx.http, ctx.config.url, {
        conversation: want.conversation,
        before: state.before,
        count: page,
      });
      const kept = batch.filter(
        (m) => want.since === null || Date.parse(m.createdAt) > want.since,
      );
      state.pages.unshift(kept);
      state.done = batch.length < page || kept.length < batch.length;
      state.before = batch[0]?.id ?? null;
    }
    return state.pages
      .flat()
      .map((body) => ({ kind: "message", id: body.id, body }));
  }

  function save(
    ctx: Provider.Ctx<Config>,
    entries: Keep.Entry[],
    done: Want | null,
  ): void {
    const { batch, bad } = read(entries);
    ctx.emit(batch);
    ctx.db.transaction(() => {
      Keep.put(ctx.db, entries, bad);
      if (done !== null) advance(ctx.db, done);
    })();
  }

  export const provider = (o: Options = defaults): Provider.Provider<Config> =>
    Provider.define({
      name: "imessage",
      config: Config,
      pace: { gap: 0, keep: 0 },

      async run(ctx) {
        ctx.db.exec(tables);
        const listed = await Api.conversations(ctx.http, ctx.config.url);
        save(
          ctx,
          listed.map((body) => ({ kind: "conversation", id: body.id, body })),
          null,
        );
        for (const want of plan(listed, marks(ctx.db))) {
          if (ctx.signal.aborted) return;
          const parts = chunks(await fresh(ctx, want, o.page), o.chunk);
          for (const [i, entries] of parts.entries())
            save(ctx, entries, i === parts.length - 1 ? want : null);
        }
      },

      async replay(ctx) {
        for (const entries of Keep.pages(ctx.db, o.chunk)) {
          const { batch, bad } = read(entries);
          ctx.emit(batch);
          Keep.mark(ctx.db, entries, bad);
        }
      },
    });
}
