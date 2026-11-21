import { z } from "zod";
import { Fail } from "../fail";
import type { Http } from "../http";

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

  async function get<T>(
    http: Http.Client,
    url: string,
    schema: z.ZodType<T>,
  ): Promise<T> {
    const result = schema.safeParse(await http.json({ url, headers }));
    if (result.success) return result.data;
    throw new Fail.Error("bad-response", {
      method: "GET",
      url,
      reason: z.prettifyError(result.error),
    });
  }

  export const maxitem = (http: Http.Client, api: string): Promise<number> =>
    get(http, `${api}/maxitem.json`, z.number().int());

  // Firebase answers an id it does not hold with null.
  export const item = (
    http: Http.Client,
    api: string,
    id: number,
  ): Promise<Item | null> =>
    get(http, `${api}/item/${id}.json`, Item.nullable());
}
