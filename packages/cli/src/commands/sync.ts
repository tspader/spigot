import type { Command } from "@spader/zargs";
import { Run } from "@spigot/core/run";
import { consola } from "consola";
import { z } from "zod";
import { Config } from "../config";
import { Render } from "../render";
import { Shared } from "../shared";

export namespace Sync {
  const Args = z.object({ source: z.string().optional() });

  async function one(d: Shared.Deps, name: string): Promise<void> {
    const seen = { threads: 0, messages: 0 };
    const summary = await Run.once(Config.source(d.config, name), d.run, {
      emit: (written) => {
        seen.threads += written.threads;
        seen.messages += written.messages;
        if (d.tty)
          process.stderr.write(
            `\r\x1b[K${name}: ${Shared.count(seen.threads)} threads · ${Shared.count(seen.messages)} messages`,
          );
      },
    }).finally(() => {
      if (d.tty) process.stderr.write("\r\x1b[K");
    });
    consola.success(Render.synced(name, summary));
  }

  export const command = (d: Shared.Deps): Command => ({
    description:
      "Fetch what is new from one source, or from every source in the config",
    positionals: {
      source: {
        type: "string",
        description: "a source name from the config",
      },
    },
    handler: (argv) =>
      Shared.guard(async () => {
        const a = Shared.parse(Args, argv);
        const names =
          a.source === undefined ? Object.keys(d.config.sources) : [a.source];
        for (const name of names) await one(d, name).catch(Shared.fail);
      }),
  });
}
