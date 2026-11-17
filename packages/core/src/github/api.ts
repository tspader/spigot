import { z } from "zod";
import type { Raw } from "../raw";
import type { Source } from "../source";
import { todo } from "../todo";

export namespace Api {
  export type Ctx = Pick<Source.Ctx, "http" | "clock">;

  export type At = { api: string; repo: string; token?: string };

  export const User = z.object({
    id: z.number().int(),
    login: z.string(),
    type: z.string(),
  });
  export type User = z.infer<typeof User>;

  export const Issue = z.object({
    number: z.number().int(),
    title: z.string(),
    body: z.string().nullable(),
    user: User.nullable(),
    created_at: z.iso.datetime(),
    updated_at: z.iso.datetime(),
    state: z.string(),
    pull_request: z.unknown().optional(),
    labels: z.array(z.object({ name: z.string() })),
    reactions: z.object({ total_count: z.number().int() }),
  });
  export type Issue = z.infer<typeof Issue>;

  export const Comment = z.object({
    id: z.number().int(),
    issue_url: z.string(),
    body: z.string().nullable(),
    user: User.nullable(),
    created_at: z.iso.datetime(),
    updated_at: z.iso.datetime(),
  });
  export type Comment = z.infer<typeof Comment>;

  export type Query = { since: string | null; page: number; count: number };

  export type Batch = { entries: Raw.Entry[]; last: string | null };

  export const issues = (ctx: Ctx, at: At, q: Query): Promise<Batch> => todo();

  export const comments = (ctx: Ctx, at: At, q: Query): Promise<Batch> =>
    todo();
}
