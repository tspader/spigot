import type { Cli as Def } from "@spader/zargs";
import { Ctl } from "./commands/ctl";
import { Read } from "./commands/read";
import { Search } from "./commands/search";
import type { Shared } from "./shared";

export namespace Cli {
  export const def = (d: Shared.Deps): Def => ({
    name: "spigot",
    description:
      "A local archive of threaded messages (GitHub issues, Zulip, iMessage, Hacker News, Google Groups) in a SQLite full-text index, searched and read as plain text",
    version: "0.0.1",
    commands: {
      search: Search.command(d),
      thread: Read.thread(d),
      message: Read.message(d),
      ctl: Ctl.command(d),
    },
  });
}
