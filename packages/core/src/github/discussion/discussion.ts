import { z } from "zod";
import { Keep } from "../../keep";
import { Provider } from "../../provider";
import { State } from "../../state";
import type { Store } from "../../store";
import { Github } from "../github";
import { Api } from "./api";

export namespace Discussion {
  // Discussions are only in GraphQL, which answers no one without a token,
  // even about a public repo.
  export const Config = z.strictObject({
    repo: Github.Repo,
    token: Github.Token,
    api: Github.Base,
  });
  export type Config = z.infer<typeof Config>;

  export type Options = Api.Sizes & { chunk: number };

  export const defaults: Options = {
    page: 50,
    comments: 20,
    replies: 10,
    chunk: 1000,
  };

  // An enterprise account has no database id, so it goes by its login.
  const id = (actor: Api.Actor | null): Store.Id | null =>
    actor === null ? null : (actor.databaseId ?? actor.login);

  const authors = (actor: Api.Actor | null): Store.Author[] =>
    actor === null
      ? []
      : [
          {
            id: id(actor)!,
            name: actor.login,
            bot: actor.__typename === "Bot" ? 1 : 0,
          },
        ];

  // A discussion's category is its container. A reply's parent is the
  // comment it answers; GitHub threads replies no deeper than that.
  const readers: Record<string, Keep.Reader> = {
    discussion: Keep.reader(Api.Discussion, (d) => ({
      containers: [{ id: d.category.id, name: d.category.name }],
      authors: authors(d.author),
      threads: [
        {
          id: d.number,
          container: d.category.id,
          author: id(d.author),
          time: Date.parse(d.createdAt),
          title: d.title,
          text: Github.blank(d.body),
          link: null,
        },
      ],
    })),
    comment: Keep.reader(Api.Comment, (c) => ({
      authors: authors(c.author),
      messages: [
        {
          id: c.databaseId,
          thread: c.discussion.number,
          parent: c.replyTo?.databaseId ?? null,
          author: id(c.author),
          time: Date.parse(c.createdAt),
          text: Github.blank(c.body),
        },
      ],
    })),
  };

  export type Read = { batch: Store.Rows; bad: Keep.Bad[] };

  export function read(entries: Keep.Entry[]): Read {
    const { batch, bad } = Keep.read(readers, entries);
    return { batch, bad };
  }

  // Discussions come in the order of a hidden time that the updatedAt they
  // show can trail by months. A cursor holds that time and an id, so a run
  // picks up after the last discussion it saw, and one touched since comes
  // again with all its comments. A reply that leaves the time alone, which
  // GitHub does now and then, waits for the next touch to its discussion.
  const cursor = "cursor";

  const Cursor = z.string().nullable();

  const held = (ctx: Provider.Ctx<Config>): string | null => {
    const text = State.get(ctx.db, cursor);
    return text === null ? null : Cursor.parse(JSON.parse(text));
  };

  export const provider = (o: Options = defaults): Provider.Provider<Config> =>
    Provider.define({
      name: "github-discussions",
      config: Config,
      pace: { gap: 1000, keep: 0.2 },

      async run(ctx) {
        const state = { after: held(ctx), more: true };
        while (state.more && !ctx.signal.aborted) {
          const page = await Api.page(ctx.http, ctx.config, o, state.after);
          state.after = page.end ?? state.after;
          state.more = page.more;
          const { batch, bad } = read(page.entries);
          ctx.emit(batch);
          ctx.db.transaction(() => {
            Keep.put(ctx.db, page.entries, bad);
            State.set(ctx.db, cursor, JSON.stringify(state.after));
          })();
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
        `https://github.com/${config.repo}/discussions/${at.thread}${at.message === undefined ? "" : `#discussioncomment-${at.message}`}`,
    });
}
