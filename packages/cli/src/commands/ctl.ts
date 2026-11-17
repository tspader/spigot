import type { Command } from "@spader/zargs";
import type { Shared } from "../shared";
import { Replay } from "./replay";
import { Status } from "./status";
import { Sync } from "./sync";

export namespace Ctl {
  export const command = (d: Shared.Deps): Command => ({
    description: "Sync, inspect, and replay the archives",
    commands: {
      sync: Sync.command(d),
      status: Status.command(d),
      replay: Replay.command(d),
    },
  });
}
