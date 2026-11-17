import { z } from "zod";
import { Keep } from "../keep";
import { Provider } from "../provider";
import { State } from "../state";
import type { Store } from "../store";
import { Api } from "./api";

export namespace Github {
  export const Config = z.strictObject({
    repo: z.string().regex(/^[^/\s]+\/[^/\s]+$/),
    token: z.string().min(1).optional(),
    api: z.url().default("https://api.github.com"),
  });
  export type Config = z.infer<typeof Config>;

  export type Options = { page: number; chunk: number };

  export const defaults: Options = { page: 100, chunk: 1000 };

  const blank = (text: string | null | undefined) =>
    text === undefined || text === null || text === "" ? null : text;

  const authors = (user: Api.User | null): Store.Author[] =>
    user === null
      ? []
      : [{ id: user.id, name: user.login, bot: user.type === "Bot" ? 1 : 0 }];

  type Reader = (body: unknown) => Store.Batch | string;

  const reader =
    <T>(schema: z.ZodType<T>, rows: (value: T) => Store.Batch): Reader =>
    (body) => {
      const result = schema.safeParse(body);
      return result.success ? rows(result.data) : z.prettifyError(result.error);
    };

  const readers: Record<string, Reader> = {
    issue: reader(Api.Issue, (i) => ({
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
        },
      ],
    })),
    comment: reader(Api.Comment, (c) => ({
      authors: authors(c.user),
      messages: [
        {
          id: c.id,
          thread: Number(c.issue_url.split("/").at(-1)),
          parent: null,
          author: c.user?.id ?? null,
          time: Date.parse(c.created_at),
          text: blank(c.body),
        },
      ],
    })),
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

  const cursor = "cursor";

  const held = (ctx: Provider.Ctx<Config>): Cursor => {
    const text = State.get(ctx.db, cursor);
    return text === null
      ? { issues: start, comments: start }
      : Cursor.parse(JSON.parse(text));
  };

  export const provider = (o: Options = defaults): Provider.Provider<Config> =>
    Provider.define({
      name: "github",
      config: Config,
      pace: { gap: 1000, keep: 0.2 },

      async run(ctx) {
        const state = held(ctx);
        for (const [name, list] of lists) {
          const pass = { full: true };
          while (pass.full && !ctx.signal.aborted) {
            const mark = state[name];
            const query =
              mark.jump === null ? mark : { since: mark.jump.since, page: 1 };
            const batch = await list(ctx.http, ctx.config, {
              ...query,
              count: o.page,
            });
            const here = landed(mark, batch);
            if (here === null) state[name] = { ...mark, jump: null };
            else {
              pass.full = batch.entries.length === o.page;
              state[name] = next(here, batch, pass.full);
            }
            const { batch: rows, bad } = read(batch.entries);
            ctx.emit(rows);
            ctx.db.transaction(() => {
              Keep.put(ctx.db, batch.entries, bad);
              State.set(ctx.db, cursor, JSON.stringify(state));
            })();
          }
        }
      },

      async replay(ctx) {
        for (const entries of Keep.pages(ctx.db, o.chunk)) {
          const { batch, bad } = read(entries);
          ctx.emit(batch);
          Keep.mark(ctx.db, entries, bad);
        }
      },

      link: (config, at) =>
        `https://github.com/${config.repo}/issues/${at.thread}${at.message === undefined ? "" : `#issuecomment-${at.message}`}`,
    });
}
