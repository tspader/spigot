import { Database } from "bun:sqlite";
import fs from "fs";
import path from "path";
import type { z } from "zod";
import type { Clock } from "./clock";
import type { Http } from "./http";
import { Keep } from "./keep";
import type { Limit } from "./limit";
import { State } from "./state";
import type { Store } from "./store";

export namespace Provider {
  export type Ctx<C> = {
    config: C;
    db: Database;
    emit: (batch: Store.Batch) => void;
    http: Http.Client;
    clock: Clock.Source;
    signal: AbortSignal;
  };

  export type Link = { thread: Store.Id; message?: Store.Id };

  export type Provider<C> = {
    name: string;
    config: z.ZodType<C>;
    pace?: Limit.Pace;
    run: (ctx: Ctx<C>) => Promise<void>;
    replay?: (ctx: Ctx<C>) => Promise<void>;
    link?: (config: C, at: Link) => string;
  };

  export type Any = Provider<any>;

  export const define = <C>(provider: Provider<C>): Provider<C> => provider;

  export const blank = (text: string | null | undefined): string | null =>
    text === undefined || text === null || text === "" ? null : text;

  const pragmas = `
pragma journal_mode = wal;
pragma synchronous = normal;
pragma busy_timeout = 10000;
`;

  export function open(file: string): Database {
    if (file !== ":memory:")
      fs.mkdirSync(path.dirname(file), { recursive: true });
    const db = new Database(file, { create: true, strict: true });
    db.exec(pragmas);
    db.exec(State.tables);
    db.exec(Keep.tables);
    return db;
  }

  export const read = (file: string): Database =>
    new Database(file, { readonly: true, strict: true });
}
