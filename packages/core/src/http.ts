import type { Clock } from "./clock";
import { todo } from "./todo";

export namespace Http {
  export type Options = {
    tries: number;
    delay: number;
    timeout: number;
    patience: number;
  };

  export const defaults: Options = {
    tries: 7,
    delay: 300,
    timeout: 20_000,
    patience: 60_000,
  };

  export type Request = { url: string; headers?: Record<string, string> };

  export type Reply = { status: number; headers: Headers };

  export const wait = (reply: Reply, now: number): number | null => todo();

  export const json = (
    clock: Clock.Source,
    o: Options,
    request: Request,
  ): Promise<unknown> => todo();
}
