import { z } from "zod";
import type { Http } from "@spigot/core/sdk";

export namespace Api {
  export const Item = z.object({
    id: z.number().int(),
    type: z.string().optional(),
    time: z.number().int().optional(),
    by: z.string().optional(),
    title: z.string().optional(),
    text: z.string().optional(),
    url: z.string().optional(),
    score: z.number().int().optional(),
    parent: z.number().int().optional(),
    poll: z.number().int().optional(),
    kids: z.array(z.number().int()).optional(),
    descendants: z.number().int().optional(),
    deleted: z.boolean().optional(),
    dead: z.boolean().optional(),
  });
  export type Item = z.infer<typeof Item>;

  const headers = { "user-agent": "spigot" };

  export const maxitem = (http: Http.Client, api: string): Promise<number> =>
    http.read({ url: `${api}/maxitem.json`, headers }, z.number().int());

  // Firebase answers an id it does not hold with null.
  export const item = (
    http: Http.Client,
    api: string,
    id: number,
  ): Promise<Item | null> =>
    http.read({ url: `${api}/item/${id}.json`, headers }, Item.nullable());
}
