#!/usr/bin/env bun
import fs from "fs";
import os from "os";
import path from "path";
import { build, defaultTheme, type Theme } from "@spader/zargs";
import { Clock } from "@spigot/core/clock";
import { Http } from "@spigot/core/http";
import { Limit } from "@spigot/core/limit";
import { Schedule } from "@spigot/core/schedule";
import { Daemon } from "./commands/daemon";
import { Config } from "./config";
import { Shared } from "./shared";

const log: Daemon.Log = {
  info: (line) => process.stdout.write(`${line}\n`),
  error: (line) => console.error(line),
};

// Editors save in more than one write, or rename a new file over the old,
// so the directory is watched and a change waits for its writes to settle.
const watch =
  (file: string) =>
  (change: () => void): (() => void) => {
    const dir = path.dirname(file);
    if (!fs.existsSync(dir)) return () => {};
    const state: { timer?: ReturnType<typeof setTimeout> } = {};
    const watcher = fs.watch(dir, (_, name) => {
      if (name !== path.basename(file)) return;
      clearTimeout(state.timer);
      state.timer = setTimeout(change, 250);
    });
    return () => {
      clearTimeout(state.timer);
      watcher.close();
    };
  };

async function main() {
  if (process.env.NO_COLOR !== undefined || !process.stdout.isTTY)
    for (const key of Object.keys(defaultTheme) as (keyof Theme)[])
      defaultTheme[key] = (value) => value;
  const clock = Clock.real();
  const shutdown = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.on(signal, () => {
      if (shutdown.signal.aborted) process.exit(130);
      log.info(`${signal}, finishing current runs`);
      shutdown.abort();
    });
  const home = os.homedir();
  const d: Daemon.Deps = {
    config: Config.init(home),
    load: () => Config.init(home),
    watch: watch(Config.file(home)),
    clock,
    run: {
      http: Http.defaults,
      clock,
      gates: Limit.gates(),
      signal: shutdown.signal,
    },
    timers: Schedule.timers(),
    log,
  };
  await build(Daemon.def(d)).parseAsync();
}

await Shared.guard(main);
