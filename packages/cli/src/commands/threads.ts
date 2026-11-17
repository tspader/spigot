import type { Command } from "@spader/zargs";
import { Search } from "@spigot/core/search";
import { Store } from "@spigot/core/store";
import { consola } from "consola";
import { z } from "zod";
import { Config } from "../config";
import { Render } from "../render";
import { Shared } from "../shared";

export namespace Threads {
  const Args = z.object({
    query: z.string().min(1),
    in: Shared.Names.optional(),
    limit: z.number().int().positive(),
    since: z.string().optional(),
    min: z.number().int().min(0),
    sort: z.enum(["top", "new"]),
    gone: z.boolean(),
    bots: z.boolean(),
  });

  export const command = (d: Shared.Deps): Command => ({
    description:
      "Search threads (topics, issues, stories) by title, text, and link, in every source or the ones --in names",
    positionals: {
      query: {
        type: "string",
        description:
          'an FTS5 query of stemmed words: "phrases", AND OR NOT, NEAR(a b, 5), prefix*, title:word; quote words with punctuation ("c++", "local-first")',
        required: true,
      },
    },
    options: {
      in: {
        type: "string",
        description: "only these sources, comma separated",
      },
      limit: {
        alias: "n",
        type: "number",
        description: "max threads",
        default: Search.defaults.limit,
      },
      since: {
        alias: "s",
        type: "string",
        description:
          "only threads started since a date (2024-06-01) or a span back from now (30d, 6m, 2y)",
      },
      min: {
        type: "number",
        description: "only threads with at least this score",
        default: Search.defaults.min,
      },
      sort: {
        type: "string",
        description: "top (highest score) or new (newest)",
        default: "top",
      },
      gone: {
        type: "boolean",
        description: "include threads the source no longer shows",
        default: false,
      },
      bots: {
        type: "boolean",
        description: "include threads started by bots",
        default: false,
      },
    },
    handler: (argv) =>
      Shared.guard(async () => {
        const a = Shared.parse(Args, argv);
        const o: Search.ThreadOptions = {
          query: a.query,
          limit: a.limit,
          since:
            a.since === undefined
              ? undefined
              : Search.since(a.since, d.clock.now()),
          min: a.min,
          sort: a.sort,
          gone: a.gone,
          bots: a.bots,
          sources: a.in,
        };
        const db = Store.read(Config.index(d.config.dir));
        const result = Promise.resolve()
          .then(() => Search.threads(db, o))
          .finally(() => db.close());
        consola.log(Render.threads(await result, o));
      }),
  });
}
