import { afterAll, expect } from "bun:test";
import fs from "fs";
import path from "path";
import { Config, Fail } from "../src/config";
import { Testing } from "./testing";

type Test = {
  name: string;
  toml: string;
  expect:
    | { sources: Record<string, { provider: string; index: string }> }
    | { issues: string[] };
};

const home = path.join(Testing.tmp, "config");
const dir = path.join(home, ".local", "share", "spigot");

afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

const tests: Test[] = [
  { name: "no sources", toml: "", expect: { sources: {} } },
  {
    name: "a source lands in the shared index",
    toml: `[sources.a]\nprovider = "github-issues"\nrepo = "o/r"`,
    expect: {
      sources: { a: { provider: "github-issues", index: Config.index(dir) } },
    },
  },
  {
    name: "a source can name its own index",
    toml: `[sources.a]\nprovider = "github-issues"\nrepo = "o/r"\nindex = "~/x.sqlite"`,
    expect: {
      sources: {
        a: { provider: "github-issues", index: path.join(home, "x.sqlite") },
      },
    },
  },
  {
    name: "an unknown provider",
    toml: `[sources.a]\nprovider = "nope"`,
    expect: { issues: ["sources.a.provider"] },
  },
  {
    name: "a key the provider rejects",
    toml: `[sources.a]\nprovider = "github-issues"\nrepo = "o/r"\nextra = 1`,
    expect: { issues: ["sources.a"] },
  },
  {
    name: "a key the provider requires",
    toml: `[sources.a]\nprovider = "github-issues"`,
    expect: { issues: ["sources.a.repo"] },
  },
  {
    name: "a bad source name",
    toml: `[sources.A]\nprovider = "github-issues"\nrepo = "o/r"`,
    expect: { issues: ["sources.A"] },
  },
];

Testing.each("config", tests, async (it) => {
  const at = path.join(home, `${it.name.replaceAll(" ", "-")}.toml`);
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(at, it.toml);
  const got = await Testing.outcome(() => Config.init(home, at));
  if ("issues" in it.expect) {
    expect(Testing.kind(got.error)).toBe("bad-config");
    const error = got.error as Fail.Error<"bad-config">;
    expect(error.data.issues.map((i) => i.key)).toEqual(it.expect.issues);
    return;
  }
  expect(got.error).toBeUndefined();
  expect(got.value!.dir).toBe(dir);
  expect(
    Object.fromEntries(
      Object.entries(got.value!.sources).map(([name, s]) => [
        name,
        { provider: s.provider.name, index: s.index },
      ]),
    ),
  ).toEqual(it.expect.sources);
  for (const [name, s] of Object.entries(got.value!.sources))
    expect(s.file).toBe(Config.store(dir, name));
});

type Interval = {
  name: string;
  toml: string;
  expect: { intervals: Record<string, number> } | { issues: string[] };
};

const source = (name: string, extra = "") =>
  `[sources.${name}]\nprovider = "github-issues"\nrepo = "o/r"\n${extra}`;

const intervals: Interval[] = [
  {
    name: "the daemon interval defaults to 900 seconds",
    toml: source("a"),
    expect: { intervals: { a: 900 } },
  },
  {
    name: "the daemon section sets the default",
    toml: `[daemon]\ninterval = 60\n${source("a")}`,
    expect: { intervals: { a: 60 } },
  },
  {
    name: "a source sets its own interval and its provider never sees it",
    toml: `[daemon]\ninterval = 60\n${source("a", "interval = 3600")}\n${source("b")}`,
    expect: { intervals: { a: 3600, b: 60 } },
  },
  {
    name: "a daemon interval under a second",
    toml: `[daemon]\ninterval = 0.5`,
    expect: { issues: ["daemon.interval"] },
  },
  {
    name: "a source interval under a second",
    toml: source("a", "interval = 0"),
    expect: { issues: ["sources.a.interval"] },
  },
  {
    name: "an unknown daemon key",
    toml: `[daemon]\nevery = 60`,
    expect: { issues: ["daemon"] },
  },
];

Testing.each("config intervals", intervals, async (it) => {
  const at = path.join(home, `${it.name.replaceAll(" ", "-")}.toml`);
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(at, it.toml);
  const got = await Testing.outcome(() => Config.init(home, at));
  if ("issues" in it.expect) {
    expect(Testing.kind(got.error)).toBe("bad-config");
    const error = got.error as Fail.Error<"bad-config">;
    expect(error.data.issues.map((i) => i.key)).toEqual(it.expect.issues);
    return;
  }
  expect(got.error).toBeUndefined();
  const config = got.value!;
  expect(
    Object.fromEntries(
      Object.values(config.sources).map((s) => [
        s.name,
        Config.interval(config, s),
      ]),
    ),
  ).toEqual(it.expect.intervals);
});
