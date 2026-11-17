import type { Command } from "@spader/zargs";
import type { Shared } from "../shared";
import { Rebuild } from "./rebuild";
import { Status } from "./status";
import { Sync } from "./sync";

export namespace Ctl {
  export const command = (d: Shared.Deps): Command => ({
    description: "Sync, inspect, and rebuild the archives",
    commands: {
      sync: Sync.command(d),
      status: Status.command(d),
      rebuild: Rebuild.command(d),
    },
  });
}
