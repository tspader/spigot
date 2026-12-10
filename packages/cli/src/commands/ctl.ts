import type { Command } from "@spader/zargs";
import type { Shared } from "../shared";
import { Indexes } from "./index";
import { Replay } from "./replay";
import { Sources } from "./source";
import { Status } from "./status";
import { Sync } from "./sync";

export namespace Ctl {
  export const command = (d: Shared.Deps): Command => ({
    description: "Sync, inspect, and replay the archives",
    commands: {
      sync: Sync.command(d),
      status: Status.command(d),
      source: Sources.command(d),
      index: Indexes.command(d),
      replay: Replay.command(d),
    },
  });
}
