import fs from "fs";
import path from "path";
import { z } from "zod";
import { Sources } from "@spigot/core/sources";

export namespace Fail {
  export type Data = {
    "bad-config": {
      file: string;
      issues: { key: string; message: string }[];
    };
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
  sources: Record<string, Sources.Config>;
}

export namespace Config {
  export const file = (home: string) =>
    path.join(home, ".config", "spigot", "config.toml");

  export const Name = z.string().regex(/^[a-z0-9][a-z0-9-]*$/);

  export const Schema = z.strictObject({
    dir: z.string().min(1).optional(),
    sources: z.record(Name, Sources.Config).default({}),
  });
  export type Schema = z.infer<typeof Schema>;

  const expand = (home: string, at: string) =>
    at === "~" || at.startsWith("~/") ? path.join(home, at.slice(1)) : at;

  const shape = (home: string, v: Schema): Config => ({
    dir: expand(home, v.dir ?? path.join(home, ".local", "share", "spigot")),
    sources: v.sources,
  });

  export const read = (at: string): unknown =>
    fs.existsSync(at) ? Bun.TOML.parse(fs.readFileSync(at, "utf8")) : {};

  export function init(home: string, at: string = file(home)): Config {
    const result = Schema.safeParse(read(at));
    if (result.success) return shape(home, result.data);
    throw new Fail.Error("bad-config", {
      file: at,
      issues: result.error.issues.map((i) => ({
        key: i.path.join("."),
        message: i.message,
      })),
    });
  }

  export const db = (config: Config, name: string): string =>
    path.join(config.dir, `${name}.sqlite`);

  export function source(config: Config, name: string): Sources.Config {
    const found = config.sources[name];
    if (found !== undefined) return found;
    throw new Fail.Error("no-source", {
      name,
      known: Object.keys(config.sources),
    });
  }
}
