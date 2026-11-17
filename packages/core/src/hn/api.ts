import { z } from "zod";
import type { Raw } from "../raw";
import type { Source } from "../source";
import { todo } from "../todo";

export namespace Api {
  export type Ctx = Pick<Source.Ctx, "http" | "clock">;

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
    deleted: z.boolean().optional(),
    dead: z.boolean().optional(),
  });
  export type Item = z.infer<typeof Item>;

  export const maxitem = (ctx: Ctx, url: string): Promise<number> => todo();

  export const item = (
    ctx: Ctx,
    url: string,
    id: number,
  ): Promise<Raw.Entry | null> => todo();
}
