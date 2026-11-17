import type { Command } from "@spader/zargs";
import { Run } from "@spigot/core/run";
import { consola } from "consola";
import { z } from "zod";
import { Config } from "../config";
import { Render } from "../render";
import { Shared } from "../shared";

export namespace Replay {
  const Args = z.object({ source: z.string() });

  export const command = (d: Shared.Deps): Command => ({
    description:
      "Rederive a source's threads and messages from what its provider kept, without fetching again",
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
        const summary = await Run.replay(
          Config.source(d.config, a.source),
          d.run,
        );
        consola.success(Render.synced(a.source, summary));
      }),
  });
}
