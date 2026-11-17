import type { Engine } from "@spigot/core/engine";
import type { Search } from "@spigot/core/search";
import type { Thread } from "@spigot/core/thread";
import { todo } from "@spigot/core/todo";

export namespace Render {
  export const when = (ms: number | null): string =>
    ms === null
      ? "unknown time"
      : new Date(ms).toISOString().slice(0, 16).replace("T", " ");

  export const cap = (text: string, n: number): string =>
    n > 0 && text.length > n
      ? `${text.slice(0, n)}… [+${text.length - n} chars]`
      : text;

  export const threads = (r: Search.Threads, o: Search.ThreadOptions): string =>
    todo();

  export const messages = (
    r: Search.Messages,
    o: Search.MessageOptions,
  ): string => todo();

  export const thread = (
    source: string,
    w: Thread.Window,
    o: { cap: number; depth: number },
  ): string => todo();

  export const synced = (source: string, s: Engine.Summary): string => todo();
}
