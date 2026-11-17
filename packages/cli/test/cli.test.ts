import { afterAll, expect } from "bun:test";
import fs from "fs";
import path from "path";
import { build } from "@spader/zargs";
import { Store } from "@spigot/core/store";
import { Testing as Core } from "@spigot/core/testing";
import { Zulip } from "@spigot/core/zulip/zulip";
import { Cli } from "../src/cli";
import { Config } from "../src/config";
import { Testing } from "./testing";

type Test = {
  name: string;
  before?: string[][];
  argv: string[];
  expect: { messages: number[] };
};

const server: Core.Zulip = {
  streams: [{ stream_id: 1, name: "S" }],
  users: [{ user_id: 7, full_name: "N", is_bot: false }],
  messages: [1, 2].map((id) => ({
    id,
    stream_id: 1,
    subject: "A",
    sender_id: 7,
    timestamp: 5,
    content: "C",
  })),
};

const sync = ["ctl", "sync"];
const topic = `z:${Zulip.thread(1, "A")}`;

afterAll(() => fs.rmSync(Testing.tmp, { recursive: true, force: true }));

const tests: Test[] = [
  { name: "sync every source", argv: sync, expect: { messages: [1, 2] } },
  {
    name: "sync one source",
    argv: [...sync, "z"],
    expect: { messages: [1, 2] },
  },
  {
    name: "status",
    before: [sync],
    argv: ["ctl", "status"],
    expect: { messages: [1, 2] },
  },
  {
    name: "rebuild",
    before: [sync],
    argv: ["ctl", "rebuild", "z"],
    expect: { messages: [1, 2] },
  },
  {
    name: "threads",
    before: [sync],
    argv: ["threads", "A"],
    expect: { messages: [1, 2] },
  },
  {
    name: "messages",
    before: [sync],
    argv: ["messages", "C", "--thread", topic],
    expect: { messages: [1, 2] },
  },
  {
    name: "thread",
    before: [sync],
    argv: ["thread", topic],
    expect: { messages: [1, 2] },
  },
  {
    name: "message",
    before: [sync],
    argv: ["message", "z:1"],
    expect: { messages: [1, 2] },
  },
];

Testing.each("spigot", tests, async (it) => {
  const dir = path.join(Testing.tmp, it.name.replaceAll(" ", "-"));
  fs.rmSync(dir, { recursive: true, force: true });
  const fake = Core.zulip(server);
  const config: Config = {
    dir,
    sources: { z: { kind: "zulip", site: fake.url } },
  };
  const d = { config, clock: Core.clock(), tty: false };
  for (const argv of [...(it.before ?? []), it.argv])
    await build(Cli.def(d)).parseAsync(argv);
  fake.stop();
  const code = process.exitCode;
  process.exitCode = undefined;
  expect(code).toBeUndefined();
  const db = Store.read(Config.db(config));
  expect(Core.ids(Store.find(db, "z"), "messages")).toEqual(it.expect.messages);
  db.close();
});
