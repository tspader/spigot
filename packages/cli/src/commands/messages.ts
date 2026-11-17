import type { Command } from "@spader/zargs";
import { Search } from "@spigot/core/search";
import { Store } from "@spigot/core/store";
import { consola } from "consola";
import { z } from "zod";
import { Render } from "../render";
import { Shared } from "../shared";

export namespace Messages {
  const Args = z.object({
    query: z.string().min(1),
    in: Shared.Names.optional(),
    thread: Shared.Ref.optional(),
    limit: z.number().int().positive(),
    since: z.string().optional(),
    sort: z.enum(["top", "rank", "new"]),
    bots: z.boolean(),
  });

  export const command = (d: Shared.Deps): Command => ({
    description: `Search messages, grouped by thread, at most ${Search.defaults.per} per thread unless --thread`,
    positionals: {
      query: {
        type: "string",
        description:
          'an FTS5 query of stemmed words: "phrases", AND OR NOT, NEAR(a b, 5), prefix*; quote words with punctuation ("c++", "local-first")',
        required: true,
      },
    },
    options: {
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
        description: "max messages",
        default: Search.defaults.limit,
      },
      since: {
        alias: "s",
        type: "string",
        description:
          "only messages since a date (2024-06-01) or a span back from now (30d, 6m, 2y)",
      },
      sort: {
        type: "string",
        description:
          "top (most direct replies), rank (best match), or new (newest)",
        default: "top",
      },
      bots: {
        type: "boolean",
        description: "include messages written by bots",
        default: false,
      },
    },
    handler: (argv) =>
      Shared.guard(async () => {
        const a = Shared.parse(Args, argv);
        const o: Search.MessageOptions = {
          query: a.query,
          limit: a.limit,
          since:
            a.since === undefined
              ? undefined
              : Search.since(a.since, d.clock.now()),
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
        const result = Promise.resolve()
          .then(() => Search.messages(db, o))
          .finally(() => db.close());
        consola.log(Render.messages(await result, o, Shared.link(d.config)));
      }),
  });
}
