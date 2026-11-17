import { z } from "zod";
import type { Source } from "../source";
import { todo } from "../todo";

export namespace Github {
  export const Config = z.strictObject({
    kind: z.literal("github"),
    repo: z.string().regex(/^[^/\s]+\/[^/\s]+$/),
    token: z.string().min(1).optional(),
    api: z.url().default("https://api.github.com"),
  });
  export type Config = z.infer<typeof Config>;

  export type Options = { page: number };

  export const defaults: Options = { page: 100 };

  export const source = (
    config: Config,
    o: Options = defaults,
  ): Source.Source => todo();
}
