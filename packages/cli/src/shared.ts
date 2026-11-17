import fs from "fs";
import { cols, defaultTheme as t } from "@spader/zargs";
import type { Clock } from "@spigot/core/clock";
import type { Search } from "@spigot/core/search";
import { Store } from "@spigot/core/store";
import { consola } from "consola";
import { z } from "zod";
import { Config } from "./config";

export namespace Shared {
  export type Deps = { config: Config; clock: Clock.Source; tty: boolean };

  export type Argv = Record<string, unknown>;

  export function parse<T>(schema: z.ZodType<T>, argv: Argv): T {
    const result = schema.safeParse(argv);
    if (result.success) return result.data;
    throw new Error(z.prettifyError(result.error));
  }

  export const fail = (error: unknown): void => {
    consola.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  };

  export const guard = (fn: () => Promise<void>): Promise<void> =>
    fn().catch(fail);

  export const fields = (rows: string[][]): void =>
    cols(rows, [t.dim, (value) => value]);

  export const count = (n: number): string => n.toLocaleString("en-US");

  export const size = (bytes: number): string =>
    bytes < 1 << 30
      ? `${(bytes / (1 << 20)).toFixed(1)} MB`
      : `${(bytes / (1 << 30)).toFixed(1)} GB`;

  export type Ref = { source: string; id: number };

  export const Ref = z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]*:\d+$/, "expected <source>:<id>, like zig:123")
    .transform((text): Ref => {
      const at = text.lastIndexOf(":");
      return { source: text.slice(0, at), id: Number(text.slice(at + 1)) };
    });

  export const Names = z
    .string()
    .transform((text) => text.split(",").map((name) => name.trim()));

  export const synced = (config: Config): string[] =>
    Object.keys(config.sources).filter((name) =>
      fs.existsSync(Config.db(config, name)),
    );

  export const targets = (config: Config, names: string[]): Search.Target[] =>
    names.map((name) => {
      Config.source(config, name);
      return { name, db: Store.read(Config.db(config, name)) };
    });

  export const close = (targets: Search.Target[]): void => {
    for (const target of targets) target.db.close();
  };
}
