import type { Cli as Def } from "@spader/zargs";
import { Ctl } from "./commands/ctl";
import { Read } from "./commands/read";
import { Search } from "./commands/search";
import type { Shared } from "./shared";

export namespace Cli {
  export const def = (d: Shared.Deps): Def => ({
    name: "spigot",
    description:
      "An archive tool for ordered, threaded text. Save, index, and search.",
    version: "0.0.1",
    commands: {
      search: Search.command(d),
      thread: Read.thread(d),
      message: Read.message(d),
      ctl: Ctl.command(d),
    },
  });
}
