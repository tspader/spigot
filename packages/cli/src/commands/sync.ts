import type { Database } from "bun:sqlite";
import type { Command } from "@spader/zargs";
import { Engine } from "@spigot/core/engine";
import { Http } from "@spigot/core/http";
import { Sources } from "@spigot/core/sources";
import { Store } from "@spigot/core/store";
import { consola } from "consola";
import { z } from "zod";
import { Config } from "../config";
import { Render } from "../render";
import { Shared } from "../shared";

export namespace Sync {
  const Args = z.object({
    source: z.string().optional(),
    budget: z.number().int().positive(),
  });

  async function one(
    d: Shared.Deps,
    db: Database,
    name: string,
    budget: number,
  ): Promise<void> {
    const source = Sources.open(Config.source(d.config, name));
    const seen = { pages: 0, entries: 0 };
    const summary = await Engine.run(
      {
        at: Store.enroll(db, name),
        source,
        http: Http.defaults,
        clock: d.clock,
      },
      { ...Engine.defaults, budget },
      {
        page: (page) => {
          seen.pages += 1;
          seen.entries += page.entries;
          if (d.tty)
            process.stderr.write(
              `\r\x1b[K${name}: ${page.op} · ${Shared.count(seen.pages)} pages · ${Shared.count(seen.entries)} entries`,
            );
        },
      },
    ).finally(() => {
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
    options: {
      budget: {
        alias: "b",
        type: "number",
        description: "max pages to fetch from each source in this run",
        default: Engine.defaults.budget,
      },
    },
    handler: (argv) =>
      Shared.guard(async () => {
        const a = Shared.parse(Args, argv);
        const names =
          a.source === undefined ? Object.keys(d.config.sources) : [a.source];
        const db = Store.open(Config.db(d.config), true);
        for (const name of names)
          await one(d, db, name, a.budget).catch(Shared.fail);
        db.close();
      }),
  });
}
