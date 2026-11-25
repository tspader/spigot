import type { Command } from "@spader/zargs";
import { Store } from "@spigot/core/store";
import { Thread } from "@spigot/core/thread";
import { z } from "zod";
import { Config } from "../config";
import { Render } from "../render";
import { Shared } from "../shared";

export namespace Read {
  const Args = z.object({
    ref: Shared.Ref,
    limit: z.number().int().positive(),
    depth: z.number().int().min(0),
    after: Shared.Id.optional(),
    cap: z.number().int().min(0),
    hidden: z.boolean(),
  });

  const command = (
    d: Shared.Deps,
    description: string,
    at: (id: Store.Id) => Thread.At,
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
        description: "max messages to show",
        default: Thread.defaults.limit,
      },
      depth: {
        type: "number",
        description: "fold replies deeper than this; 0 shows every level",
        default: Thread.defaults.depth,
      },
      after: {
        type: "string",
        description:
          "continue after this message id, as the last page's hint prints it",
      },
      cap: {
        type: "number",
        description: "max characters per message; 0 for no cap",
        default: Render.defaults.cap,
      },
      hidden: {
        type: "boolean",
        description: "include replies their source hides, like flagged ones",
        default: false,
      },
    },
    handler: (argv) =>
      Shared.guard(async () => {
        const a = Shared.parse(Args, argv);
        const source = Config.source(d.config, a.ref.source);
        const link = Shared.link(d.config);
        const db = Store.read(source.index);
        const window = Promise.resolve()
          .then(() =>
            Thread.window(
              Thread.load(Store.find(db, a.ref.source), at(a.ref.id)),
              {
                limit: a.limit,
                depth: a.depth,
                after: a.after,
                hidden: a.hidden,
              },
            ),
          )
          .finally(() => db.close());
        Shared.print(
          Render.thread(a.ref.source, await window, {
            ...a,
            link: (to) => link(a.ref.source, to),
          }),
        );
      }),
  });

  export const thread = (d: Shared.Deps): Command =>
    command(
      d,
      "Show a thread and its messages as plain text, replies under what they answer, in their source's order where it has one, else oldest first",
      (id) => ({ thread: id }),
    );

  export const message = (d: Shared.Deps): Command =>
    command(
      d,
      "Show a message under its thread and the messages it answers, then its replies, or in a flat thread the messages after it",
      (id) => ({ message: id }),
    );
}
