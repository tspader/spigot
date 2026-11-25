import fs from "fs";
import path from "path";
import { z } from "zod";
import { Providers } from "@spigot/providers/providers";
import type { Run } from "@spigot/core/run";

export namespace Fail {
  export type Issue = { key: string; message: string };

  export type Data = {
    "bad-config": { file: string; issues: Issue[] };
    "no-source": { name: string; known: string[] };
  };
  export type Kind = keyof Data;

  const messages: { [K in Kind]: (data: Data[K]) => string } = {
    "bad-config": (d) =>
      `${d.issues.map((i) => (i.key === "" ? i.message : `${i.key}: ${i.message}`)).join("; ")} (in ${d.file})`,
    "no-source": (d) =>
      `no source named ${d.name}; the config has ${d.known.length === 0 ? "none" : d.known.join(", ")}`,
  };

  export class Error<K extends Kind = Kind> extends globalThis.Error {
    constructor(
      readonly kind: K,
      readonly data: Data[K],
    ) {
      super((messages[kind] as (data: Data[K]) => string)(data));
      this.name = "ConfigError";
    }
  }
}

export interface Config {
  dir: string;
  sources: Record<string, Config.Source>;
  daemon?: Config.Daemon;
}

export namespace Config {
  export const file = (home: string) =>
    path.join(home, ".config", "spigot", "config.toml");

  export const Name = z.string().regex(/^[a-z0-9][a-z0-9-]*$/);

  export type Source = Run.Source & { interval?: number };

  const Interval = z.number().min(1);

  const Entry = z.looseObject({
    provider: z.string().min(1),
    index: z.string().min(1).optional(),
    interval: Interval.optional(),
  });
  type Entry = z.infer<typeof Entry>;

  export const Daemon = z.strictObject({ interval: Interval.default(900) });
  export type Daemon = z.infer<typeof Daemon>;

  export const Schema = z.strictObject({
    dir: z.string().min(1).optional(),
    daemon: Daemon.prefault({}),
    sources: z.record(Name, Entry).default({}),
  });
  export type Schema = z.infer<typeof Schema>;

  const expand = (home: string, at: string) =>
    at === "~" || at.startsWith("~/") ? path.join(home, at.slice(1)) : at;

  const issues = (error: z.ZodError, prefix: string[] = []): Fail.Issue[] =>
    error.issues.map((i) => ({
      key: [...prefix, ...i.path].join("."),
      message: i.message,
    }));

  export const index = (dir: string) => path.join(dir, "index.sqlite");

  export const store = (dir: string, name: string) =>
    path.join(dir, "sources", `${name}.sqlite`);

  type Read =
    | { ok: true; source: Source }
    | { ok: false; issues: Fail.Issue[] };

  // Spigot reads provider, index and interval; the provider checks the rest.
  function enter(home: string, dir: string, name: string, entry: Entry): Read {
    const { provider: kind, index: at, interval, ...rest } = entry;
    const provider = Providers.all[kind];
    if (provider === undefined)
      return {
        ok: false,
        issues: [
          {
            key: `sources.${name}.provider`,
            message: `no provider named ${kind}; the known ones are ${Object.keys(Providers.all).join(", ")}`,
          },
        ],
      };
    const result = provider.config.safeParse(rest);
    if (!result.success)
      return { ok: false, issues: issues(result.error, ["sources", name]) };
    return {
      ok: true,
      source: {
        name,
        provider,
        config: result.data,
        index: at === undefined ? index(dir) : expand(home, at),
        file: store(dir, name),
        interval,
      },
    };
  }

  function shape(home: string, at: string, v: Schema): Config {
    const dir = expand(
      home,
      v.dir ?? path.join(home, ".local", "share", "spigot"),
    );
    const read = Object.entries(v.sources).map(([name, entry]) =>
      enter(home, dir, name, entry),
    );
    const bad = read.flatMap((r) => (r.ok ? [] : r.issues));
    if (bad.length > 0)
      throw new Fail.Error("bad-config", { file: at, issues: bad });
    return {
      dir,
      daemon: v.daemon,
      sources: Object.fromEntries(
        read.flatMap((r) => (r.ok ? [[r.source.name, r.source]] : [])),
      ),
    };
  }

  export const read = (at: string): unknown =>
    fs.existsSync(at) ? Bun.TOML.parse(fs.readFileSync(at, "utf8")) : {};

  export function init(home: string, at: string = file(home)): Config {
    const result = Schema.safeParse(read(at));
    if (result.success) return shape(home, at, result.data);
    throw new Fail.Error("bad-config", {
      file: at,
      issues: issues(result.error),
    });
  }

  export const indexes = (config: Config): string[] => [
    ...new Set([
      index(config.dir),
      ...Object.values(config.sources).map((s) => s.index),
    ]),
  ];

  export function source(config: Config, name: string): Source {
    const found = config.sources[name];
    if (found !== undefined) return found;
    throw new Fail.Error("no-source", {
      name,
      known: Object.keys(config.sources),
    });
  }

  export const interval = (config: Config, source: Source): number =>
    source.interval ?? (config.daemon ?? Daemon.parse({})).interval;
}
