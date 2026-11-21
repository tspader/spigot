import { cols, defaultTheme as t } from "@spader/zargs";
import type { Clock } from "@spigot/core/clock";
import type { Run } from "@spigot/core/run";
import type { Store } from "@spigot/core/store";
import { consola } from "consola";
import { z } from "zod";
import { Config } from "./config";
import type { Render } from "./render";

export namespace Shared {
  export type Deps = {
    config: Config;
    clock: Clock.Source;
    run: Run.Deps;
    tty: boolean;
    term: Render.Term;
  };

  export type Argv = Record<string, unknown>;

  export function parse<T>(schema: z.ZodType<T>, argv: Argv): T {
    const result = schema.safeParse(argv);
    if (result.success) return result.data;
    throw new Error(z.prettifyError(result.error));
  }

  // Results go straight to stdout: consola rewrites `code` and _emphasis_
  // in what it logs, which corrupts quoted text and refs.
  export const print = (text: string): void => {
    process.stdout.write(`${text}\n`);
  };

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

  export const id = (text: string): Store.Id =>
    /^\d+$/.test(text) ? Number(text) : text;

  export const Id = z.string().min(1).transform(id);

  export type Ref = { source: string; id: Store.Id };

  export const Ref = z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]*:./, "expected <source>:<id>, like zig:123")
    .transform((text): Ref => {
      const at = text.indexOf(":");
      return { source: text.slice(0, at), id: id(text.slice(at + 1)) };
    });

  export const Names = z
    .string()
    .transform((text) =>
      text
        .split(",")
        .map((name) => name.trim())
        .filter((name) => name !== ""),
    )
    .refine((names) => names.length > 0, "expected source names, like a,b");

  // A search reads one index file: the shared one, or the one its sources share.
  export function index(config: Config, names?: string[]): string {
    if (names === undefined) return Config.index(config.dir);
    const files = Map.groupBy(
      names,
      (name) => Config.source(config, name).index,
    );
    if (files.size === 1) return [...files.keys()][0]!;
    const where = [...files].map(
      ([file, held]) => `${held.join(", ")} in ${file}`,
    );
    throw new Error(
      `a search reads one index file, but these sources live in ${files.size}: ${where.join("; ")}; search them separately`,
    );
  }

  // A provider's own commands read the one source it runs, or the one named.
  export function pick(
    config: Config,
    provider: string,
    name?: string,
  ): Config.Source {
    if (name !== undefined) {
      const found = Config.source(config, name);
      if (found.provider.name === provider) return found;
      throw new Error(
        `${name} runs the ${found.provider.name} provider, not ${provider}`,
      );
    }
    const all = Object.values(config.sources).filter(
      (s) => s.provider.name === provider,
    );
    if (all.length === 1) return all[0]!;
    throw new Error(
      all.length === 0
        ? `no source in the config runs the ${provider} provider`
        : `${all.length} sources in the config run the ${provider} provider (${all.map((s) => s.name).join(", ")}); pick one with --source`,
    );
  }

  export const link =
    (config: Config): Render.Link =>
    (source, at) => {
      const found = config.sources[source];
      return found?.provider.link?.(found.config, at) ?? null;
    };
}
