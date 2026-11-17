import { z } from "zod";
import type { Source } from "../source";
import { todo } from "../todo";

export namespace Hn {
  export const Config = z.strictObject({
    kind: z.literal("hn"),
    api: z.url().default("https://hacker-news.firebaseio.com/v0"),
    from: z.number().int().positive().default(1),
    refresh: z.number().int().min(0).default(2),
  });
  export type Config = z.infer<typeof Config>;

  export type Options = { concurrency: number; chunk: number };

  export const defaults: Options = { concurrency: 32, chunk: 2000 };

  export const source = (
    config: Config,
    o: Options = defaults,
  ): Source.Source => todo();
}
