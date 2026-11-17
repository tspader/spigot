import type { Command } from "@spader/zargs";
import { Store } from "@spigot/core/store";
import { Thread } from "@spigot/core/thread";
import { consola } from "consola";
import { z } from "zod";
import { Config } from "../config";
import { Render } from "../render";
import { Shared } from "../shared";

export namespace Read {
  const Args = z.object({
    ref: Shared.Ref,
    limit: z.number().int().positive(),
    depth: z.number().int().min(0),
    after: z.number().int().positive().optional(),
    cap: z.number().int().min(0),
    gone: z.boolean(),
  });

  const command = (
    d: Shared.Deps,
    description: string,
    at: (id: number) => Thread.At,
  ): Command => ({
    description,
    positionals: {
      ref: {
        type: "string",
        description: "<source>:<id>, as search prints it",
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
        description: "max characters per message; 0 for no cap",
        default: 1000,
      },
      gone: {
        type: "boolean",
        description: "include replies the source no longer shows",
        default: false,
      },
    },
    handler: (argv) =>
      Shared.guard(async () => {
        const a = Shared.parse(Args, argv);
        const db = Store.read(Config.index(d.config.dir));
        const window = Promise.resolve()
          .then(() =>
            Thread.window(
              Thread.load(Store.find(db, a.ref.source), at(a.ref.id)),
              {
                limit: a.limit,
                depth: a.depth,
                after: a.after,
                gone: a.gone,
              },
            ),
          )
          .finally(() => db.close());
        consola.log(Render.thread(a.ref.source, await window, a));
      }),
  });

  export const thread = (d: Shared.Deps): Command =>
    command(
      d,
      "Show a thread and its replies, in the source's own order, as plain text",
      (id) => ({ thread: id }),
    );

  export const message = (d: Shared.Deps): Command =>
    command(
      d,
      "Show a message with its thread, the messages it answers, and its replies",
      (id) => ({ message: id }),
    );
}
