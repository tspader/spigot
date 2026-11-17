import fs from "fs";
import type { Command } from "@spader/zargs";
import { Keep } from "@spigot/core/keep";
import { Provider } from "@spigot/core/provider";
import type { Run } from "@spigot/core/run";
import { Store } from "@spigot/core/store";
import { Config } from "../config";
import { Shared } from "../shared";

export namespace Status {
  type Held = { threads: number; messages: number };

  const none: Held = { threads: 0, messages: 0 };

  function held(source: Run.Source): Held {
    if (!fs.existsSync(source.index)) return none;
    const db = Store.read(source.index);
    const known = Store.sources(db).some((s) => s.name === source.name);
    const at = known ? Store.find(db, source.name) : null;
    const counts =
      at === null
        ? none
        : {
            threads: Store.count(at, "threads"),
            messages: Store.count(at, "messages"),
          };
    db.close();
    return counts;
  }

  function unreadable(source: Run.Source): number {
    if (!fs.existsSync(source.file)) return 0;
    const db = Provider.read(source.file);
    const bad = Keep.bad(db).length;
    db.close();
    return bad;
  }

  function one(source: Run.Source): string[][] {
    const counts = held(source);
    return [
      [source.name, source.provider.name],
      ["  threads", Shared.count(counts.threads)],
      ["  messages", Shared.count(counts.messages)],
      ["  unreadable", Shared.count(unreadable(source))],
    ];
  }

  const sized = (file: string): string[] => [
    "index",
    `${file} (${fs.existsSync(file) ? Shared.size(fs.statSync(file).size) : "not created"})`,
  ];

  export const command = (d: Shared.Deps): Command => ({
    description: "Show each index file's size and what each source holds",
    handler: () =>
      Shared.guard(async () => {
        Shared.fields([
          ...Config.indexes(d.config).map(sized),
          ...Object.values(d.config.sources).flatMap(one),
        ]);
      }),
  });
}
