import { z } from "zod";
import { Limit } from "../limit";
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

  // GitHub orders and filters on a hidden time that the updated_at it returns
  // can trail or lead by years, so no row's updated_at is a safe next since.
  // A jump to a later since is kept only if the last row before it comes back,
  // which proves nothing between them was skipped; otherwise the crawl turns
  // the page from where it was.
  const Jump = z.object({ since: z.string(), anchor: z.number().int() });

  const Mark = z.object({
    since: z.string().nullable(),
    page: z.number().int(),
    jump: Jump.nullable().default(null),
  });
  type Mark = z.infer<typeof Mark>;

  const Cursor = z.object({ issues: Mark, comments: Mark });
  type Cursor = z.infer<typeof Cursor>;

  const start: Mark = { since: null, page: 1, jump: null };

  const lists = [
    ["issues", Api.issues],
    ["comments", Api.comments],
  ] as const;

  const later = (a: string | null, b: string | null) =>
    a === null || (b !== null && b > a) ? b : a;

  const next = (here: Mark, batch: Api.Batch, full: boolean): Mark => {
    const last = batch.entries.at(-1);
    const since = later(here.since, batch.top);
    const step = { since: here.since, page: full ? here.page + 1 : here.page };
    return last === undefined || since === null || since === here.since
      ? { ...step, jump: null }
      : { ...step, jump: { since, anchor: last.id } };
  };

  const landed = (mark: Mark, batch: Api.Batch): Mark | null => {
    const { jump } = mark;
    if (jump === null) return mark;
    return batch.entries.some((entry) => entry.id === jump.anchor)
      ? { since: jump.since, page: 1, jump: null }
      : null;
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
          const mark = state[name];
          const query =
            mark.jump === null ? mark : { since: mark.jump.since, page: 1 };
          const batch = await list(ctx, at, { ...query, count: o.page });
          const here = landed(mark, batch);
          if (here === null) state[name] = { ...mark, jump: null };
          else {
            pass.full = batch.entries.length === o.page;
            state[name] = next(here, batch, pass.full);
          }
          yield {
            entries: batch.entries,
            cursor: JSON.stringify(state),
            marks: [],
          };
        }
      }
    }

    return {
      limit: {
        bucket: Limit.bucket(config.api, config.token),
        gap: 1000,
        keep: 0.2,
      },
      tail,
      normalize: (_, entries) => Source.normalize(readers, entries),
    };
  }
}
