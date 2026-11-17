#!/usr/bin/env bun
import os from "os";
import { build, defaultTheme, type Theme } from "@spader/zargs";
import { Clock } from "@spigot/core/clock";
import { Cli } from "./cli";
import { Config } from "./config";
import { Shared } from "./shared";

async function main() {
  if (process.env.NO_COLOR !== undefined || !process.stdout.isTTY)
    for (const key of Object.keys(defaultTheme) as (keyof Theme)[])
      defaultTheme[key] = (value) => value;
  const d: Shared.Deps = {
    config: Config.init(os.homedir()),
    clock: Clock.real(),
    tty: process.stderr.isTTY === true,
  };
  await build(Cli.def(d)).parseAsync();
}

await Shared.guard(main);
