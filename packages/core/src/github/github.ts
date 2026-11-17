import { z } from "zod";
import { Source } from "../source";
import type { Store } from "../store";
import { Api } from "./api";

export namespace Github {
  export const Config = z.strictObject({
    kind: z.literal("github"),
    repo: z.string().regex(/^[^/\s]+\/[^/\s]+$/),
    token: z.string().min(1).optional(),
    api: z.url().default("https://api.github.com"),
  });
  export type Config = z.infer<typeof Config>;

  export type Options = { page: number };

  export const defaults: Options = { page: 100 };

  const blank = (text: string | null | undefined) =>
    text === undefined || text === null || text === "" ? null : text;

  const authors = (user: Api.User | null): Store.Author[] =>
    user === null
      ? []
      : [{ id: user.id, name: user.login, bot: user.type === "Bot" ? 1 : 0 }];

  const readers: Record<string, Source.Reader> = {
    issue: Source.reader(Api.Issue, (i) => ({
      authors: authors(i.user),
      threads: [
        {
          id: i.number,
          container: null,
          author: i.user?.id ?? null,
          time: Date.parse(i.created_at),
          title: i.title,
          text: blank(i.body),
          link: null,
          score: i.reactions?.total_count ?? null,
          kids: null,
          extra: JSON.stringify({
            state: i.state,
            pull: i.pull_request !== undefined,
            labels: i.labels.map((label) => label.name),
          }),
          gone: 0,
        },
      ],
    })),
    comment: Source.reader(Api.Comment, (c) => ({
      authors: authors(c.user),
      messages: [
        {
          id: c.id,
          thread: Number(c.issue_url.split("/").at(-1)),
          parent: null,
          author: c.user?.id ?? null,
          time: Date.parse(c.created_at),
          text: blank(c.body),
          kids: null,
          gone: 0,
        },
      ],
    })),
  };

  const Mark = z.object({
    since: z.string().nullable(),
    page: z.number().int(),
  });
  type Mark = z.infer<typeof Mark>;

  const Cursor = z.object({ issues: Mark, comments: Mark });
  type Cursor = z.infer<typeof Cursor>;

  const start: Mark = { since: null, page: 1 };

  const lists = [
    ["issues", Api.issues],
    ["comments", Api.comments],
  ] as const;

  const next = (mark: Mark, batch: Api.Batch, full: boolean): Mark => {
    if (!full) return { since: batch.last ?? mark.since, page: 1 };
    return batch.last === mark.since
      ? { since: mark.since, page: mark.page + 1 }
      : { since: batch.last, page: 1 };
  };

  export function source(config: Config, o: Options = defaults): Source.Source {
    const at: Api.At = config;

    async function* tail(
      ctx: Source.Ctx,
      cursor: string | null,
    ): AsyncGenerator<Source.Page> {
      const state: Cursor =
        cursor === null
          ? { issues: start, comments: start }
          : Cursor.parse(JSON.parse(cursor));
      for (const [name, list] of lists) {
        const pass = { full: true };
        while (pass.full) {
          const batch = await list(ctx, at, { ...state[name], count: o.page });
          pass.full = batch.entries.length === o.page;
          state[name] = next(state[name], batch, pass.full);
          yield {
            entries: batch.entries,
            cursor: JSON.stringify(state),
            marks: [],
          };
        }
      }
    }

    return {
      tail,
      normalize: (_, entries) => Source.normalize(readers, entries),
    };
  }
}
