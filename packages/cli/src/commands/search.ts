import type { Database } from "bun:sqlite";
import type { Command } from "@spader/zargs";
import { Fail } from "@spigot/core/fail";
import { Search as Core } from "@spigot/core/search";
import { Store } from "@spigot/core/store";
import { z } from "zod";
import { Render } from "../render";
import { Shared } from "../shared";

export namespace Search {
  const Args = z.object({
    query: z.string().min(1),
    threads: z.boolean(),
    messages: z.boolean(),
    in: Shared.Names.optional(),
    thread: Shared.Ref.optional(),
    limit: z.number().int().positive().optional(),
    since: z.string().optional(),
    sort: z.enum(["top", "rank", "new"]),
    bots: z.boolean(),
  });

  // Both kinds share the screen, so each gets half as many by default.
  const limits = { one: Core.defaults.limit, both: Core.defaults.limit / 2 };

  // Asked says whether the kinds were named, by flag or by a thread to search.
  type Kinds = { threads: boolean; messages: boolean; asked: boolean };

  // A thread to search in has only messages to give.
  function kinds(a: z.infer<typeof Args>): Kinds {
    if (a.thread === undefined)
      return a.threads === a.messages
        ? { threads: true, messages: true, asked: a.threads }
        : { threads: a.threads, messages: a.messages, asked: true };
    if (a.threads && !a.messages)
      throw new Error(
        "--thread searches messages, so it cannot go with --threads",
      );
    return { threads: false, messages: true, asked: true };
  }

  // A query on a column only threads have (title:, link:) cannot search
  // messages; unless they were asked for, they are left out.
  function messages(
    db: Database,
    o: Core.MessageOptions,
    k: Kinds,
  ): Core.Messages | null {
    if (!k.messages) return null;
    try {
      return Core.messages(db, o);
    } catch (error) {
      if (k.asked || !Fail.is(error, "bad-query")) throw error;
      return null;
    }
  }

  export const command = (d: Shared.Deps): Command => ({
    description: `Search threads (issues, topics, stories) by title, text, and link, and messages grouped by thread, at most ${Core.defaults.per} per thread unless --thread; both unless --threads or --messages`,
    positionals: {
      query: {
        type: "string",
        description:
          'an FTS5 query of stemmed words: "phrases", AND OR NOT, NEAR(a b, 5), prefix*, title:word (threads only); quote words with punctuation ("c++", "local-first")',
        required: true,
      },
    },
    options: {
      threads: {
        type: "boolean",
        description: "only threads",
        default: false,
      },
      messages: {
        type: "boolean",
        description: "only messages",
        default: false,
      },
      in: {
        type: "string",
        description:
          "only these sources, comma separated; they must share an index file",
      },
      thread: {
        type: "string",
        description: "only messages in this thread, as <source>:<id>",
      },
      limit: {
        alias: "n",
        type: "number",
        description: `max results of each kind; ${limits.one}, or ${limits.both} each when searching both`,
      },
      since: {
        alias: "s",
        type: "string",
        description:
          "only threads started and messages written since a date (2024-06-01) or a span back from now (30d, 6m, 2y)",
      },
      sort: {
        type: "string",
        description:
          "top (most messages in a thread, most direct replies to a message), rank (best match), or new (newest)",
        default: "top",
      },
      bots: {
        type: "boolean",
        description: "include threads started and messages written by bots",
        default: false,
      },
    },
    handler: (argv) =>
      Shared.guard(async () => {
        const a = Shared.parse(Args, argv);
        const k = kinds(a);
        const o: Core.MessageOptions = {
          query: a.query,
          limit:
            a.limit ?? (k.threads && k.messages ? limits.both : limits.one),
          since:
            a.since === undefined
              ? undefined
              : Core.since(a.since, d.clock.now()),
          sort: a.sort,
          bots: a.bots,
          sources: a.in,
          in:
            a.thread === undefined
              ? undefined
              : { source: a.thread.source, thread: a.thread.id },
        };
        const names =
          a.thread === undefined ? a.in : [...(a.in ?? []), a.thread.source];
        const db = Store.read(Shared.index(d.config, names));
        const found = Promise.resolve()
          .then(
            (): Render.Found => ({
              threads: k.threads ? Core.threads(db, o) : null,
              messages: messages(db, o, k),
            }),
          )
          .finally(() => db.close());
        Shared.print(
          Render.search(await found, o, Shared.link(d.config), d.term),
        );
      }),
  });
}
