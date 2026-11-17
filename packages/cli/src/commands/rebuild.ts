import type { Command } from "@spader/zargs";
import { Engine } from "@spigot/core/engine";
import { Sources } from "@spigot/core/sources";
import { Store } from "@spigot/core/store";
import { consola } from "consola";
import { z } from "zod";
import { Config } from "../config";
import { Shared } from "../shared";

export namespace Rebuild {
  const Args = z.object({ source: z.string() });

  export const command = (d: Shared.Deps): Command => ({
    description:
      "Rederive a source's threads and messages from what was fetched, without fetching again",
    positionals: {
      source: {
        type: "string",
        description: "a source name from the config",
        required: true,
      },
    },
    handler: (argv) =>
      Shared.guard(async () => {
        const a = Shared.parse(Args, argv);
        const source = Sources.open(Config.source(d.config, a.source));
        const db = Store.open(Config.db(d.config));
        const rebuilt = Promise.resolve()
          .then(() => Engine.rebuild({ at: Store.find(db, a.source), source }))
          .finally(() => db.close());
        const { entries, bad } = await rebuilt;
        consola.success(
          `${a.source}: ${Shared.count(entries)} entries, ${Shared.count(bad)} unreadable`,
        );
      }),
  });
}
