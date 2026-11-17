import { z } from "zod";
import { Github } from "./github/github";
import { Hn } from "./hn/hn";
import type { Source } from "./source";
import { Zulip } from "./zulip/zulip";

export namespace Sources {
  export const Config = z.discriminatedUnion("kind", [
    Zulip.Config,
    Github.Config,
    Hn.Config,
  ]);
  export type Config = z.infer<typeof Config>;

  export function open(config: Config): Source.Source {
    switch (config.kind) {
      case "zulip":
        return Zulip.source(config);
      case "github":
        return Github.source(config);
      case "hn":
        return Hn.source(config);
    }
  }
}
