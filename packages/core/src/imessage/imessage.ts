import { z } from "zod";
import { Id } from "../id";
import { Limit } from "../limit";
import { Mark } from "../mark";
import type { Raw } from "../raw";
import { Source } from "../source";
import { Api } from "./api";

export namespace Imessage {
  export const Config = z.strictObject({
    kind: z.literal("imessage"),
    url: z.url(),
  });
  export type Config = z.infer<typeof Config>;

  export type Options = { page: number; chunk: number };

  export const defaults: Options = { page: 200, chunk: 5000 };

  export type Want = {
    conversation: string;
    since: number | null;
    upto: number;
  };

  export const thread = (conversation: string): number => Id.hash(conversation);

  export const plan = (
    conversations: Api.Conversation[],
    marks: Map<number, number>,
  ): Want[] =>
    conversations.flatMap((c): Want[] => {
      const upto = Date.parse(c.lastMessageAt);
      const mark = marks.get(thread(c.id));
      if (mark !== undefined && upto <= mark) return [];
      return [{ conversation: c.id, since: mark ?? null, upto }];
    });

  const blank = (text: string) => (text === "" ? null : text);

  const me = "me";

  const readers: Record<string, Source.Reader> = {
    conversation: Source.reader(Api.Conversation, (c) => ({
      threads: [
        {
          id: thread(c.id),
          container: null,
          author: null,
          time: null,
          title: blank(c.name) ?? blank(c.memberNames.join(", ")),
          text: null,
          link: null,
          score: null,
          kids: null,
          extra: null,
          gone: 0,
        },
      ],
    })),
    message: Source.reader(Api.Message, (m) => {
      const author = Id.hash(m.isFromMe ? me : m.sender);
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
            thread: thread(m.conversationId),
            parent: null,
            author,
            time: Date.parse(m.createdAt),
            text: blank(m.text),
            kids: null,
            gone: 0,
          },
        ],
      };
    }),
  };

  const chunks = <T>(items: T[], size: number): T[][] =>
    Array.from({ length: Math.ceil(items.length / size) }, (_, i) =>
      items.slice(i * size, (i + 1) * size),
    );

  export function source(config: Config, o: Options = defaults): Source.Source {
    async function fresh(ctx: Api.Ctx, want: Want): Promise<Raw.Entry[]> {
      const state: {
        before: number | null;
        pages: Api.Message[][];
        done: boolean;
      } = { before: null, pages: [], done: false };
      while (!state.done) {
        const batch = await Api.messages(ctx, config.url, {
          conversation: want.conversation,
          before: state.before,
          count: o.page,
        });
        const kept = batch.filter(
          (m) => want.since === null || Date.parse(m.createdAt) > want.since,
        );
        state.pages.unshift(kept);
        state.done = batch.length < o.page || kept.length < batch.length;
        state.before = batch[0]?.id ?? null;
      }
      return state.pages
        .flat()
        .map((body) => ({ kind: "message", id: body.id, body }));
    }

    async function* conversation(
      ctx: Source.Ctx,
      want: Want,
    ): AsyncGenerator<Source.Page> {
      const parts = chunks(await fresh(ctx, want), o.chunk);
      const mark = { id: thread(want.conversation), value: want.upto };
      for (const entries of parts.slice(0, -1))
        yield { entries, cursor: null, marks: [] };
      yield { entries: parts.at(-1) ?? [], cursor: null, marks: [mark] };
    }

    async function* tail(ctx: Source.Ctx): AsyncGenerator<Source.Page> {
      const conversations = await Api.conversations(ctx, config.url);
      yield {
        entries: conversations.map((body) => ({
          kind: "conversation",
          id: thread(body.id),
          body,
        })),
        cursor: null,
        marks: [],
      };
      for (const want of plan(conversations, Mark.get(ctx)))
        yield* conversation(ctx, want);
    }

    return {
      limit: { bucket: Limit.bucket(config.url), gap: 0, keep: 0 },
      tail,
      normalize: (_, entries) => Source.normalize(readers, entries),
    };
  }
}
