import { Fail } from "./fail";
import { Github } from "./github/github";
import { Hn } from "./hn/hn";
import { Imessage } from "./imessage/imessage";
import type { Provider } from "./provider";
import { Zulip } from "./zulip/zulip";

export namespace Providers {
  export const all: Record<string, Provider.Any> = {
    github: Github.provider(),
    hn: Hn.provider(),
    imessage: Imessage.provider(),
    zulip: Zulip.provider(),
  };

  export function find(name: string): Provider.Any {
    const found = all[name];
    if (found !== undefined) return found;
    throw new Fail.Error("no-provider", { name, known: Object.keys(all) });
  }
}
