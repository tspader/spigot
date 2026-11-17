import { afterAll, expect } from "bun:test";
import fs from "fs";
import path from "path";
import { Config, type Fail } from "../src/config";
import { Testing } from "./testing";

type Test = {
  name: string;
  text?: string;
  expect: { config?: Config; error?: Fail.Kind; keys?: string[] };
};

const home = "/h";
const base: Config = { dir: "/h/.local/share/spigot", sources: {} };

afterAll(() => fs.rmSync(Testing.tmp, { recursive: true, force: true }));

const tests: Test[] = [
  { name: "defaults without a file", expect: { config: base } },
  {
    name: "dir",
    text: `dir = "/d"`,
    expect: { config: { ...base, dir: "/d" } },
  },
  {
    name: "tilde is home",
    text: `dir = "~/A"`,
    expect: { config: { ...base, dir: "/h/A" } },
  },
  {
    name: "a source of each kind, with its defaults",
    text: `
[sources.z]
kind = "zulip"
site = "https://z.example"

[sources.g]
kind = "github"
repo = "o/r"

[sources.h]
kind = "hn"

[sources.i]
kind = "imessage"
url = "https://i.example"
`,
    expect: {
      config: {
        ...base,
        sources: {
          i: { kind: "imessage", url: "https://i.example" },
          z: { kind: "zulip", site: "https://z.example" },
          g: { kind: "github", repo: "o/r", api: "https://api.github.com" },
          h: {
            kind: "hn",
            api: "https://hacker-news.firebaseio.com/v0",
            from: 1,
            refresh: 2,
          },
        },
      },
    },
  },
  {
    name: "every key of a source",
    text: `
[sources.z]
kind = "zulip"
site = "https://z.example"
email = "E"
key = "K"
streams = ["S"]
`,
    expect: {
      config: {
        ...base,
        sources: {
          z: {
            kind: "zulip",
            site: "https://z.example",
            email: "E",
            key: "K",
            streams: ["S"],
          },
        },
      },
    },
  },
  {
    name: "an unknown kind",
    text: `
[sources.z]
kind = "A"
`,
    expect: { error: "bad-config", keys: ["sources.z.kind"] },
  },
  {
    name: "a key the kind does not have",
    text: `
[sources.h]
kind = "hn"
repo = "o/r"
`,
    expect: { error: "bad-config", keys: ["sources.h"] },
  },
  {
    name: "a source name that cannot be addressed",
    text: `
[sources."a:b"]
kind = "hn"
`,
    expect: { error: "bad-config", keys: ["sources.a:b"] },
  },
  {
    name: "an unknown key",
    text: `dirr = "A"`,
    expect: { error: "bad-config", keys: [""] },
  },
];

Testing.each("Config.init", tests, async (it) => {
  const dir = path.join(Testing.tmp, it.name.replaceAll(" ", "-"));
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "config.toml");
  if (it.text !== undefined) fs.writeFileSync(file, it.text);
  const { value, error } = await Testing.outcome(() => Config.init(home, file));
  fs.rmSync(dir, { recursive: true });
  expect(value).toEqual(it.expect.config);
  expect(Testing.kind(error)).toBe(it.expect.error);
  if (it.expect.keys !== undefined)
    expect(error).toMatchObject({
      data: { issues: it.expect.keys.map((key) => ({ key })) },
    });
});

type Source = {
  name: string;
  source: string;
  expect: { kind?: Config["sources"][string]["kind"]; error?: Fail.Kind };
};

const config: Config = {
  dir: "/d",
  sources: { z: { kind: "imessage", url: "http://i" } },
};

const sources: Source[] = [
  {
    name: "a source the config has",
    source: "z",
    expect: { kind: "imessage" },
  },
  {
    name: "a source the config does not have",
    source: "y",
    expect: { error: "no-source" },
  },
];

Testing.each("Config.source", sources, async (it) => {
  const { value, error } = await Testing.outcome(() =>
    Config.source(config, it.source),
  );
  expect(value?.kind).toBe(it.expect.kind);
  expect(Testing.kind(error)).toBe(it.expect.error);
});

type Db = { name: string; expect: string };

const dbs: Db[] = [
  { name: "one database, in dir", expect: "/d/spigot.sqlite" },
];

Testing.each("Config.db", dbs, (it) => {
  expect(Config.db(config)).toBe(it.expect);
});
