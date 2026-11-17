import type { Cli } from "@spader/zargs";
import type { Clock } from "@spigot/core/clock";
import { Run } from "@spigot/core/run";
import { Schedule } from "@spigot/core/schedule";
import { z } from "zod";
import { Config } from "../config";
import { Render } from "../render";
import { Shared } from "../shared";

export namespace Daemon {
  export type Log = {
    info: (line: string) => void;
    error: (line: string) => void;
  };

  export type Deps = {
    config: Config;
    clock: Clock.Source;
    run: Run.Deps;
    timers: Schedule.Timers;
    log: Log;
  };

  const Args = z.object({ once: z.boolean() });

  const secs = (ms: number) => `${Number((ms / 1000).toFixed(1))}s`;

  const reason = (error: unknown) =>
    error instanceof Error ? error.message : String(error);

  const job = (d: Deps, source: Config.Source): Schedule.Job<Run.Summary> => ({
    name: source.name,
    every: Config.interval(d.config, source) * 1000,
    run: () => Run.once(source, d.run),
  });

  const events = (d: Deps): Schedule.Events<Run.Summary> => ({
    done: (name, summary, ms) =>
      d.log.info(`${Render.synced(name, summary)} (${secs(ms)})`),
    failed: (name, error, failures, wait) =>
      d.log.error(
        wait === null
          ? `${name}: ${reason(error)}`
          : `${name}: ${reason(error)} (failure ${failures}, next try in ${secs(wait)})`,
      ),
  });

  export const def = (d: Deps): Cli => ({
    name: "spigot-daemon",
    description:
      "Keep every source in the config current, each on its own interval",
    version: "0.0.1",
    options: {
      once: {
        type: "boolean",
        description: "run every source once and exit",
        default: false,
      },
    },
    handler: (argv) =>
      Shared.guard(async () => {
        const a = Shared.parse(Args, argv);
        const jobs = Object.values(d.config.sources).map((s) => job(d, s));
        if (jobs.length === 0) return d.log.info("no sources in the config");
        if (!a.once)
          d.log.info(
            `syncing ${jobs.map((j) => `${j.name} every ${secs(j.every)}`).join(", ")} (dir: ${d.config.dir})`,
          );
        const s: Schedule.Deps = {
          clock: d.clock,
          timers: d.timers,
          signal: d.run.signal,
        };
        await (a.once ? Schedule.once : Schedule.every)(jobs, s, events(d));
      }),
  });
}
