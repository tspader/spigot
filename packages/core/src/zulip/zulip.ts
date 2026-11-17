import { z } from "zod";
import { Id } from "../id";
import { Mark } from "../mark";
import type { Raw } from "../raw";
import { Source } from "../source";
import { Api } from "./api";

export namespace Zulip {
  export const Config = z.strictObject({
    kind: z.literal("zulip"),
    site: z.url(),
    email: z.string().min(1).optional(),
    key: z.string().min(1).optional(),
    streams: z.array(z.string().min(1)).min(1).optional(),
  });
  export type Config = z.infer<typeof Config>;

  export type Options = { page: number };

  export const defaults: Options = { page: 5000 };

  export type Want = { topic: string; anchor: number; upto: number };

  const resolved = /^✔ /;

  export const thread = (stream: number, topic: string): number =>
    Id.hash(stream, topic.replace(resolved, ""));

  export const plan = (
    stream: number,
    topics: Api.Topic[],
    marks: Map<number, number>,
  ): Want[] =>
    topics.flatMap((topic): Want[] => {
      const mark = marks.get(thread(stream, topic.name));
      if (mark !== undefined && topic.max_id <= mark) return [];
      return [{ topic: topic.name, anchor: mark ?? 0, upto: topic.max_id }];
    });

  function newest(entries: Raw.Entry[]): Mark.Mark[] {
    const marks = new Map<number, number>();
    for (const entry of entries) {
      const message = Api.Message.safeParse(entry.body);
      if (!message.success) continue;
      const id = thread(message.data.stream_id, message.data.subject);
      marks.set(id, Math.max(marks.get(id) ?? 0, message.data.id));
    }
    return [...marks].map(([id, value]) => ({ id, value }));
  }

  const blank = (text: string) => (text === "" ? null : text);

  const readers: Record<string, Source.Reader> = {
    stream: Source.reader(Api.Stream, (s) => ({
      containers: [{ id: s.stream_id, name: s.name }],
    })),
    user: Source.reader(Api.User, (u) => ({
      authors: [{ id: u.user_id, name: u.full_name, bot: u.is_bot ? 1 : 0 }],
    })),
    message: Source.reader(Api.Message, (m) => ({
      threads: [
        {
          id: thread(m.stream_id, m.subject),
          container: m.stream_id,
          author: null,
          time: null,
          title: m.subject,
          text: null,
          link: null,
          score: null,
          kids: null,
          extra: null,
          gone: 0,
        },
      ],
      messages: [
        {
          id: m.id,
          thread: thread(m.stream_id, m.subject),
          parent: null,
          author: m.sender_id,
          time: m.timestamp * 1000,
          text: blank(m.content),
          kids: null,
          gone: 0,
        },
      ],
    })),
  };

  const Cursor = z.object({
    rest: z.array(z.number().int()),
    anchor: z.number().int(),
  });
  type Cursor = z.infer<typeof Cursor>;

  type Read = { entries: Raw.Entry[]; anchor: number; last: boolean };

  export function source(config: Config, o: Options = defaults): Source.Source {
    const at: Api.At = config;

    async function wanted(ctx: Api.Ctx): Promise<Raw.Entry[]> {
      const all = await Api.streams(ctx, at);
      const names = config.streams;
      return names === undefined
        ? all
        : all.filter((entry) =>
            names.includes(Api.Stream.parse(entry.body).name),
          );
    }

    async function* history(
      ctx: Api.Ctx,
      q: { stream: number; topic?: string },
      anchor: number,
    ): AsyncGenerator<Read> {
      const state = { anchor, last: false };
      while (!state.last) {
        const batch = await Api.messages(ctx, at, {
          ...q,
          anchor: state.anchor,
          count: o.page,
        });
        state.last = batch.last || batch.entries.length === 0;
        state.anchor = batch.entries.at(-1)?.id ?? state.anchor;
        yield {
          entries: batch.entries,
          anchor: state.anchor,
          last: state.last,
        };
      }
    }

    async function* topic(
      ctx: Source.Ctx,
      stream: number,
      want: Want,
    ): AsyncGenerator<Source.Page> {
      const id = thread(stream, want.topic);
      for await (const read of history(
        ctx,
        { stream, topic: want.topic },
        want.anchor,
      ))
        yield {
          entries: read.entries,
          cursor: null,
          marks: read.last
            ? [{ id, value: Math.max(want.upto, read.anchor) }]
            : [],
        };
    }

    async function* tail(ctx: Source.Ctx): AsyncGenerator<Source.Page> {
      yield { entries: await Api.users(ctx, at), cursor: null, marks: [] };
      const streams = await wanted(ctx);
      yield { entries: streams, cursor: null, marks: [] };
      const held = Mark.get(ctx);
      for (const stream of streams)
        for (const want of plan(
          stream.id,
          await Api.topics(ctx, at, stream.id),
          held,
        ))
          yield* topic(ctx, stream.id, want);
    }

    async function* begin(ctx: Source.Ctx): AsyncGenerator<Source.Page> {
      const users = await Api.users(ctx, at);
      const streams = await wanted(ctx);
      const rest = streams.map((stream) => stream.id);
      yield {
        entries: [...users, ...streams],
        cursor: JSON.stringify({ rest, anchor: 0 }),
        marks: [],
      };
      yield* resume(ctx, { rest, anchor: 0 });
    }

    async function* resume(
      ctx: Source.Ctx,
      from: Cursor,
    ): AsyncGenerator<Source.Page> {
      const state = { ...from };
      while (state.rest.length > 0) {
        const [stream, ...later] = state.rest as [number, ...number[]];
        for await (const read of history(ctx, { stream }, state.anchor)) {
          const cursor: Cursor = read.last
            ? { rest: later, anchor: 0 }
            : { rest: state.rest, anchor: read.anchor };
          yield {
            entries: read.entries,
            cursor: JSON.stringify(cursor),
            marks: newest(read.entries),
          };
        }
        state.rest = later;
        state.anchor = 0;
      }
    }

    return {
      tail,
      scan: (ctx, cursor) =>
        cursor === null
          ? begin(ctx)
          : resume(ctx, Cursor.parse(JSON.parse(cursor))),
      normalize: (_, entries) => Source.normalize(readers, entries),
    };
  }
}
