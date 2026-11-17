import { Fail } from "./fail";
import { Github } from "./github/github";
import type { Provider } from "./provider";

export namespace Providers {
  export const all: Record<string, Provider.Any> = {
    github: Github.provider(),
  };

  export function find(name: string): Provider.Any {
    const found = all[name];
    if (found !== undefined) return found;
    throw new Fail.Error("no-provider", { name, known: Object.keys(all) });
  }
}
