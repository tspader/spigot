import type { Database } from "bun:sqlite";
import fs from "fs";
import type { Command } from "@spader/zargs";
import { Engine } from "@spigot/core/engine";
import { Limit } from "@spigot/core/limit";
import { Store } from "@spigot/core/store";
import type { Task } from "@spigot/core/task";
import { Config } from "../config";
import { Render } from "../render";
import { Shared } from "../shared";

export namespace Status {
  const tail = (task: Task.State): string =>
    task.done === null
      ? "never caught up"
      : `caught up ${Render.when(task.done)}`;

  function one(db: Database, name: string): string[][] {
    const status = Engine.status(Store.find(db, name));
    return [
      [name, ""],
      ["  threads", Shared.count(status.threads)],
      ["  messages", Shared.count(status.messages)],
      ["  unreadable", Shared.count(status.bad)],
      ["  tail", tail(status.task)],
    ];
  }

  const held = (hold: Limit.Hold): string[] => [
    "waiting",
    `${hold.bucket} until ${Render.when(hold.until)}`,
  ];

  export const command = (d: Shared.Deps): Command => ({
    description: "Show the database's size and how fresh each source is",
    handler: () =>
      Shared.guard(async () => {
        const file = Config.db(d.config);
        const db = Store.read(file);
        const rows = Store.sources(db).flatMap((source) =>
          one(db, source.name),
        );
        const holds = Limit.held(db, d.clock.now()).map(held);
        db.close();
        Shared.fields([
          ["db", `${file} (${Shared.size(fs.statSync(file).size)})`],
          ...rows,
          ...holds,
        ]);
      }),
  });
}
