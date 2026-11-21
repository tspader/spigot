#!/usr/bin/env bun
import os from "os";
import { build, defaultTheme, type Theme } from "@spader/zargs";
import { Clock } from "@spigot/core/clock";
import { Http } from "@spigot/core/http";
import { Limit } from "@spigot/core/limit";
import { Cli } from "./cli";
import { Config } from "./config";
import { Render } from "./render";
import { Shared } from "./shared";

async function main() {
  if (process.env.NO_COLOR !== undefined || !process.stdout.isTTY)
    for (const key of Object.keys(defaultTheme) as (keyof Theme)[])
      defaultTheme[key] = (value) => value;
  const clock = Clock.real();
  const stop = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.once(signal, () => stop.abort());
  const d: Shared.Deps = {
    config: Config.init(os.homedir()),
    clock,
    run: {
      http: Http.defaults,
      clock,
      gates: Limit.gates(),
      signal: stop.signal,
    },
    tty: process.stderr.isTTY === true,
    term: Render.term(process.stdout, process.env.NO_COLOR === undefined),
  };
  await build(Cli.def(d)).parseAsync();
}

await Shared.guard(main);
