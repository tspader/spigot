import fs from "fs";
import type { Command } from "@spader/zargs";
import { Keep } from "@spigot/core/keep";
import { Provider } from "@spigot/core/provider";
import type { Run } from "@spigot/core/run";
import { Store } from "@spigot/core/store";
import { Render } from "../render";
import { Shared } from "../shared";

export namespace Sources {
  export type Held = { threads: number; messages: number; sync: Store.Sync };

  const none: Held = {
    threads: 0,
    messages: 0,
    sync: { synced: null, failed: null, error: null },
  };

  export function held(source: Run.Source): Held {
    if (!fs.existsSync(source.index)) return none;
    const db = Store.read(source.index);
    const known = Store.sources(db).some((s) => s.name === source.name);
    const at = known ? Store.find(db, source.name) : null;
    const got =
      at === null
        ? none
        : {
            threads: Store.count(at, "threads"),
            messages: Store.count(at, "messages"),
            sync: Store.sync(at),
          };
    db.close();
    return got;
  }

  function unreadable(source: Run.Source): number {
    if (!fs.existsSync(source.file)) return 0;
    const db = Provider.read(source.file);
    const bad = Keep.bad(db).length;
    db.close();
    return bad;
  }

  export const command = (d: Shared.Deps): Command => ({
    description:
      "Show each source's kind, what it holds, and when it last caught up",
    handler: () =>
      Shared.guard(async () => {
        const sources = Object.values(d.config.sources);
        if (sources.length === 0)
          return Shared.print("no sources in the config");
        const now = d.clock.now();
        const rows = sources.map((s) => ({ s, held: held(s) }));
        Shared.print(
          Render.table(
            d.term,
            ["source", "kind", "threads", "messages", "unreadable", "synced"],
            [
              rows.map((r) => r.s.name),
              rows.map((r) => r.s.provider.name),
              rows.map((r) => Shared.count(r.held.threads)),
              rows.map((r) => Shared.count(r.held.messages)),
              rows.map((r) => Shared.count(unreadable(r.s))),
              rows.map((r) => Render.ago(now, r.held.sync.synced)),
            ],
            {
              format: [
                (value) => value,
                (value, row) =>
                  Render.kind(d.term, sources[row]!.provider.name)(value),
              ],
            },
          ),
        );
      }),
  });
}
