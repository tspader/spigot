import type { Database } from "bun:sqlite";
import fs from "fs";
import type { Command } from "@spader/zargs";
import { Engine } from "@spigot/core/engine";
import { Store } from "@spigot/core/store";
import type { Task } from "@spigot/core/task";
import { Config } from "../config";
import { Render } from "../render";
import { Shared } from "../shared";

export namespace Status {
  const waiting = (state: Task.State): string[] =>
    state.wait === null ? [] : [`waiting until ${Render.when(state.wait)}`];

  const tail = (state: Task.State): string =>
    [
      state.done === null
        ? "never caught up"
        : `caught up ${Render.when(state.done)}`,
      ...waiting(state),
    ].join(", ");

  const scan = (state: Task.State): string =>
    [
      state.done === null ? "never finished" : Render.when(state.done),
      ...(state.cursor === null ? [] : ["in progress"]),
      ...waiting(state),
    ].join(", ");

  const scanned = (state: Task.State): string[][] =>
    state.done === null && state.cursor === null
      ? []
      : [["  scan", scan(state)]];

  function one(db: Database, name: string): string[][] {
    const status = Engine.status(Store.find(db, name));
    return [
      [name, ""],
      ["  threads", Shared.count(status.threads)],
      ["  messages", Shared.count(status.messages)],
      ["  unreadable", Shared.count(status.bad)],
      ["  tail", tail(status.tasks.tail)],
      ...scanned(status.tasks.scan),
    ];
  }

  export const command = (d: Shared.Deps): Command => ({
    description: "Show the database's size and how fresh each source is",
    handler: () =>
      Shared.guard(async () => {
        const file = Config.db(d.config);
        const db = Store.read(file);
        const rows = Store.sources(db).flatMap((source) =>
          one(db, source.name),
        );
        db.close();
        Shared.fields([
          ["db", `${file} (${Shared.size(fs.statSync(file).size)})`],
          ...rows,
        ]);
      }),
  });
}
