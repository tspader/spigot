import { Fail } from "./fail";
import { Discussion } from "./github/discussion/discussion";
import { Issue } from "./github/issue/issue";
import { Groups } from "./groups/groups";
import { Hn } from "./hn/hn";
import { Imessage } from "./imessage/imessage";
import type { Provider } from "./provider";
import { Zulip } from "./zulip/zulip";

export namespace Providers {
  export const all: Record<string, Provider.Any> = {
    "github-discussions": Discussion.provider(),
    "github-issues": Issue.provider(),
    "google-groups": Groups.provider(),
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
