import fs from "fs";
import type { Command } from "@spader/zargs";
import { Engine } from "@spigot/core/engine";
import { Store } from "@spigot/core/store";
import type { Task } from "@spigot/core/task";
import { Config } from "../config";
import { Render } from "../render";
import { Shared } from "../shared";

export namespace Status {
  const task = (state: Task.State): string =>
    [
      state.done === null ? "never finished" : Render.when(state.done),
      ...(state.cursor === null ? [] : ["in progress"]),
      ...(state.wait === null
        ? []
        : [`waiting until ${Render.when(state.wait)}`]),
    ].join(", ");

  function one(d: Shared.Deps, name: string): string[][] {
    const file = Config.db(d.config, name);
    const db = Store.read(file);
    const status = Engine.status(db);
    db.close();
    return [
      [name, `${file} (${Shared.size(fs.statSync(file).size)})`],
      ["  threads", Shared.count(status.threads)],
      ["  messages", Shared.count(status.messages)],
      ["  unreadable", Shared.count(status.bad)],
      ["  tail", task(status.tasks.tail)],
      ["  scan", task(status.tasks.scan)],
    ];
  }

  export const command = (d: Shared.Deps): Command => ({
    description: "Show each synced source's size and how fresh it is",
    handler: () =>
      Shared.guard(async () => {
        Shared.fields(Shared.synced(d.config).flatMap((name) => one(d, name)));
      }),
  });
}
