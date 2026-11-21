import type { Command, Option } from "@spader/zargs";
import { Db } from "@spigot/core/hn/db";
import { Search } from "@spigot/core/hn/search";
import { Thread } from "@spigot/core/hn/thread";
import { Search as Core } from "@spigot/core/search";
import type { Store } from "@spigot/core/store";
import { z } from "zod";
import { Render } from "../render";
import { Shared } from "../shared";

export namespace Hn {
  const source: Option = {
    type: "string",
    description: "the hn source to read; required when the config has several",
  };

  const since = (d: Shared.Deps, raw?: string) =>
    raw === undefined ? undefined : Core.since(raw, d.clock.now());

  function read<T>(
    d: Shared.Deps,
    name: string | undefined,
    fn: (at: Store.Scope) => T,
  ): Promise<T> {
    const at = Db.open(Shared.pick(d.config, "hn", name));
    return Promise.resolve()
      .then(() => fn(at))
      .finally(() => at.db.close());
  }

  const Stories = z.object({
    query: z.string().min(1),
    limit: z.number().int().positive(),
    since: z.string().optional(),
    min: z.number().int().min(0),
    sort: z.enum(["top", "new"]),
    dead: z.boolean(),
    source: z.string().optional(),
  });

  const stories = (d: Shared.Deps): Command => ({
    description:
      "Search stories, Ask and Show HNs, jobs, and polls by title, text, and url",
    positionals: {
      query: {
        type: "string",
        description:
          'an FTS5 query of stemmed words: "phrases", AND OR NOT, NEAR(a b, 5), prefix*, title:word; quote words with punctuation ("c++", "local-first")',
        required: true,
      },
    },
    options: {
      limit: {
        alias: "n",
        type: "number",
        description: "max stories",
        default: Search.defaults.limit,
      },
      since: {
        alias: "s",
        type: "string",
        description:
          "only stories since a date (2024-06-01) or a span back from now (30d, 6m, 2y)",
      },
      min: {
        type: "number",
        description: "only stories with at least this many points",
        default: Search.defaults.min,
      },
      sort: {
        type: "string",
        description: "top (most points) or new (newest)",
        default: "top",
      },
      dead: {
        type: "boolean",
        description: "include dead (flagged or killed) and deleted stories",
        default: false,
      },
      source,
    },
    handler: (argv) =>
      Shared.guard(async () => {
        const a = Shared.parse(Stories, argv);
        const o: Search.StoryOptions = {
          query: a.query,
          limit: a.limit,
          since: since(d, a.since),
          min: a.min,
          sort: a.sort,
          dead: a.dead,
        };
        const result = await read(d, a.source, (at) => Search.stories(at, o));
        Shared.print(
          Render.stories(result, { ...o, source: a.source }, d.term),
        );
      }),
  });

  const Comments = z.object({
    query: z.string().min(1),
    limit: z.number().int().positive(),
    since: z.string().optional(),
    in: z.number().int().positive().optional(),
    sort: z.enum(["top", "rank", "new"]),
    source: z.string().optional(),
  });

  const comments = (d: Shared.Deps): Command => ({
    description: `Search comments, grouped by thread, at most ${Search.defaults.per} per thread unless --in`,
    positionals: {
      query: {
        type: "string",
        description:
          'an FTS5 query of stemmed words: "phrases", AND OR NOT, NEAR(a b, 5), prefix*; quote words with punctuation ("c++", "local-first")',
        required: true,
      },
    },
    options: {
      limit: {
        alias: "n",
        type: "number",
        description: "max comments",
        default: Search.defaults.limit,
      },
      since: {
        alias: "s",
        type: "string",
        description:
          "only comments since a date (2024-06-01) or a span back from now (30d, 6m, 2y)",
      },
      in: {
        type: "number",
        description: "only comments in the thread of this story or comment",
      },
      sort: {
        type: "string",
        description: "top (most replies), rank (best match), or new (newest)",
        default: "top",
      },
      source,
    },
    handler: (argv) =>
      Shared.guard(async () => {
        const a = Shared.parse(Comments, argv);
        const o: Search.CommentOptions = {
          query: a.query,
          limit: a.limit,
          since: since(d, a.since),
          in: a.in,
          sort: a.sort,
        };
        const result = await read(d, a.source, (at) => Search.comments(at, o));
        Shared.print(
          Render.comments(result, { ...o, source: a.source }, d.term),
        );
      }),
  });

  const Item = z.object({
    id: z.number().int().positive(),
    limit: z.number().int().positive(),
    depth: z.number().int().min(0),
    after: z.number().int().positive().optional(),
    cap: z.number().int().min(0),
    dead: z.boolean(),
    source: z.string().optional(),
  });

  const thread = (d: Shared.Deps): Command => ({
    description:
      "Show a story or comment and its replies in HN's ranked order, as plain text",
    positionals: {
      id: {
        type: "number",
        description: "a story, comment, or poll id",
        required: true,
      },
    },
    options: {
      limit: {
        alias: "n",
        type: "number",
        description: "max replies to show",
        default: Thread.defaults.limit,
      },
      depth: {
        type: "number",
        description: "fold replies deeper than this; 0 shows every level",
        default: Thread.defaults.depth,
      },
      after: {
        type: "number",
        description: "continue after this reply id",
      },
      cap: {
        type: "number",
        description: "max characters per item; 0 for no cap",
        default: Render.defaults.cap,
      },
      dead: {
        type: "boolean",
        description: "include flagged and killed replies",
        default: false,
      },
      source,
    },
    handler: (argv) =>
      Shared.guard(async () => {
        const a = Shared.parse(Item, argv);
        const window = await read(d, a.source, (at) =>
          Thread.window(Thread.load(at, a.id), {
            limit: a.limit,
            depth: a.depth,
            after: a.after,
            dead: a.dead,
          }),
        );
        Shared.print(Render.item(window, a));
      }),
  });

  export const command = (d: Shared.Deps): Command => ({
    description:
      "Search and read Hacker News by points, comment counts, and HN's own reply order",
    commands: {
      stories: stories(d),
      comments: comments(d),
      thread: thread(d),
    },
  });
}
