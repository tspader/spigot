import { z } from "zod";
import type { Raw } from "../raw";
import type { Source } from "../source";
import { todo } from "../todo";

export namespace Api {
  export type Ctx = Pick<Source.Ctx, "http" | "clock">;

  export type At = { site: string; email?: string; key?: string };

  export const Stream = z.object({
    stream_id: z.number().int(),
    name: z.string(),
  });
  export type Stream = z.infer<typeof Stream>;

  export const User = z.object({
    user_id: z.number().int(),
    full_name: z.string(),
    is_bot: z.boolean(),
  });
  export type User = z.infer<typeof User>;

  export const Topic = z.object({
    name: z.string(),
    max_id: z.number().int(),
  });
  export type Topic = z.infer<typeof Topic>;

  export const Message = z.object({
    id: z.number().int(),
    sender_id: z.number().int(),
    timestamp: z.number().int(),
    content: z.string(),
    stream_id: z.number().int(),
    subject: z.string(),
  });
  export type Message = z.infer<typeof Message>;

  export type Query = {
    stream: number;
    topic?: string;
    anchor: number;
    count: number;
  };

  export type Batch = { entries: Raw.Entry[]; last: boolean };

  export const streams = (ctx: Ctx, at: At): Promise<Raw.Entry[]> => todo();

  export const users = (ctx: Ctx, at: At): Promise<Raw.Entry[]> => todo();

  export const topics = (ctx: Ctx, at: At, stream: number): Promise<Topic[]> =>
    todo();

  export const messages = (ctx: Ctx, at: At, q: Query): Promise<Batch> =>
    todo();
}
