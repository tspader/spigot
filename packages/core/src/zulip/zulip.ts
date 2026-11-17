import { z } from "zod";
import { Id } from "../id";
import type { Source } from "../source";
import { todo } from "../todo";
import type { Api } from "./api";

export namespace Zulip {
  export const Config = z.strictObject({
    kind: z.literal("zulip"),
    site: z.url(),
    email: z.string().min(1).optional(),
    key: z.string().min(1).optional(),
    streams: z.array(z.string().min(1)).min(1).optional(),
  });
  export type Config = z.infer<typeof Config>;

  export type Options = { page: number };

  export const defaults: Options = { page: 5000 };

  export type Want = { topic: string; anchor: number };

  const resolved = /^✔ /;

  export const thread = (stream: number, topic: string): number =>
    Id.hash(stream, topic.replace(resolved, ""));

  export const plan = (
    stream: number,
    topics: Api.Topic[],
    heads: Map<number, number>,
  ): Want[] => todo();

  export const source = (
    config: Config,
    o: Options = defaults,
  ): Source.Source => todo();
}
