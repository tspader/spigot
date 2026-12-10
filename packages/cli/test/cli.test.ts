import { afterAll, expect } from "bun:test";
import fs from "fs";
import path from "path";
import { build } from "@spader/zargs";
import { Issue } from "@spigot/providers/github/issue/issue";
import { Store } from "@spigot/core/store";
import { Testing as Core } from "@spigot/core/testing";
import { Fake } from "@spigot/providers/testing";
import { Cli } from "../src/cli";
import { Config } from "../src/config";
import { Render } from "../src/render";
import { Testing } from "./testing";

type Test = {
  name: string;
  before?: string[][];
  argv: string[];
  expect: { threads: number[]; messages: number[] };
};

const user = { id: 9, login: "U", type: "User" };

const server: Fake.Github = {
  issues: [1, 2].map((number) => ({
    number,
    updated_at: `2026-01-01T00:00:0${number}Z`,
    title: "A",
    body: "B",
    user,
    created_at: "2026-01-01T00:00:00Z",
    state: "open",
    labels: [],
  })),
  comments: [
    {
      id: 10,
      updated_at: "2026-01-02T00:00:00Z",
      issue_url: "https://x/repos/o/r/issues/1",
      body: "C",
      user,
      created_at: "2026-01-02T00:00:00Z",
    },
  ],
};

const sync = ["ctl", "sync"];
const held = { threads: [1, 2], messages: [10] };

afterAll(() => fs.rmSync(Testing.tmp, { recursive: true, force: true }));

const tests: Test[] = [
  { name: "sync every source", argv: sync, expect: held },
  { name: "sync one source", argv: [...sync, "g"], expect: held },
  { name: "sync twice", before: [sync], argv: sync, expect: held },
  { name: "status", before: [sync], argv: ["ctl", "status"], expect: held },
  {
    name: "status before any sync",
    argv: ["ctl", "status"],
    expect: { threads: [], messages: [] },
  },
  { name: "source", before: [sync], argv: ["ctl", "source"], expect: held },
  {
    name: "source before any sync",
    argv: ["ctl", "source"],
    expect: { threads: [], messages: [] },
  },
  { name: "index", before: [sync], argv: ["ctl", "index"], expect: held },
  {
    name: "replay",
    before: [sync],
    argv: ["ctl", "replay", "g"],
    expect: held,
  },
];

Testing.each("spigot", tests, async (it) => {
  const dir = path.join(Testing.tmp, it.name.replaceAll(" ", "-"));
  fs.rmSync(dir, { recursive: true, force: true });
  const fake = Fake.github(server);
  const config: Config = {
    dir,
    sources: {
      g: {
        name: "g",
        provider: Issue.provider(),
        config: { repo: "o/r", api: fake.url },
        index: Config.index(dir),
        file: Config.store(dir, "g"),
      },
    },
  };
  const run = Core.deps();
  const d = { config, clock: run.clock, run, tty: false, term: Render.plain };
  for (const argv of [...(it.before ?? []), it.argv])
    await build(Cli.def(d)).parseAsync(argv);
  fake.stop();
  const code = process.exitCode;
  process.exitCode = undefined;
  expect(code).toBeUndefined();
  if (!fs.existsSync(Config.index(dir))) {
    expect(it.expect).toEqual({ threads: [], messages: [] });
    return;
  }
  const db = Store.read(Config.index(dir));
  const at = Store.find(db, "g");
  expect(Core.ids(at, "threads")).toEqual(it.expect.threads);
  expect(Core.ids(at, "messages")).toEqual(it.expect.messages);
  db.close();
});
