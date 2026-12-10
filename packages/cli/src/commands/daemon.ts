import fs from "fs";
import path from "path";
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
    // Reads the config again, and calls back once its file has changed.
    load: () => Config;
    watch: (change: () => void) => () => void;
    clock: Clock.Source;
    run: Run.Deps;
    timers: Schedule.Timers;
    log: Log;
  };

  // What a running daemon leaves in the data dir, so status can find it.
  export const Mark = z.object({ pid: z.number().int(), started: z.number() });
  export type Mark = z.infer<typeof Mark>;

  export const mark = (dir: string) => path.join(dir, "daemon.json");

  const Args = z.object({ once: z.boolean() });

  const secs = (ms: number) => `${Number((ms / 1000).toFixed(1))}s`;

  const reason = (error: unknown) =>
    error instanceof Error ? error.message : String(error);

  const job = (
    config: Config,
    source: Config.Source,
    run: Run.Deps,
  ): Schedule.Job<Run.Summary> => ({
    name: source.name,
    every: Config.interval(config, source) * 1000,
    run: () => Run.once(source, run),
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

  const every = (config: Config, sources: Config.Source[]) =>
    sources
      .map((s) => `${s.name} every ${secs(Config.interval(config, s) * 1000)}`)
      .join(", ");

  async function once(d: Deps): Promise<void> {
    const jobs = Object.values(d.config.sources).map((s) =>
      job(d.config, s, d.run),
    );
    if (jobs.length === 0) return d.log.info("no sources in the config");
    const s = { clock: d.clock, timers: d.timers, signal: d.run.signal };
    await Schedule.once(jobs, s, events(d));
  }

  // A source runs until the daemon stops or its entry changes.
  type Live = { key: string; stop: AbortController; done: Promise<void> };

  const key = (config: Config, s: Config.Source) =>
    JSON.stringify([
      s.provider.name,
      s.config,
      s.index,
      s.file,
      Config.interval(config, s),
    ]);

  // A source whose entry changed starts again only once its old run has
  // settled, so two runs never write one source at once.
  function start(
    d: Deps,
    config: Config,
    source: Config.Source,
    first: number,
    after: Promise<void>,
  ): Live {
    const stop = new AbortController();
    const signal = AbortSignal.any([d.run.signal, stop.signal]);
    const s = { clock: d.clock, timers: d.timers, signal };
    const j = job(config, source, { ...d.run, signal });
    const done = after.then(() => Schedule.one(j, s, events(d), first));
    return { key: key(config, source), stop, done };
  }

  type Changes = { started: Config.Source[]; dropped: string[] };

  function apply(
    d: Deps,
    config: Config,
    live: Map<string, Live>,
    runs: Promise<void>[],
  ): Changes {
    const dropped = [...live.keys()].filter(
      (name) => config.sources[name] === undefined,
    );
    const started = Object.values(config.sources).filter(
      (s) => live.get(s.name)?.key !== key(config, s),
    );
    for (const name of [...dropped, ...started.map((s) => s.name)])
      live.get(name)?.stop.abort();
    for (const name of dropped) live.delete(name);
    for (const [i, s] of started.entries()) {
      const old = live.get(s.name)?.done ?? Promise.resolve();
      const next = start(d, config, s, i * Schedule.defaults.stagger, old);
      live.set(s.name, next);
      runs.push(next.done);
    }
    return { started, dropped };
  }

  const stopped = (signal: AbortSignal): Promise<void> =>
    new Promise((resolve) => {
      if (signal.aborted) return resolve();
      signal.addEventListener("abort", () => resolve(), { once: true });
    });

  // Runs every source on its interval until stopped, taking up each change
  // to the config as it is saved; one that does not parse is logged and the
  // sources go on as they were.
  async function serve(d: Deps): Promise<void> {
    const live = new Map<string, Live>();
    const runs: Promise<void>[] = [];
    const sources = Object.values(d.config.sources);
    d.log.info(
      sources.length === 0
        ? "no sources in the config"
        : `syncing ${every(d.config, sources)} (dir: ${d.config.dir})`,
    );
    apply(d, d.config, live, runs);
    const reload = () => {
      const read = Shared.attempt(d.load);
      if (!read.ok)
        return d.log.error(`config not reloaded: ${reason(read.error)}`);
      const c = apply(d, read.value, live, runs);
      const said = [
        ...(c.started.length === 0
          ? []
          : [`syncing ${every(read.value, c.started)}`]),
        ...(c.dropped.length === 0 ? [] : [`dropped ${c.dropped.join(", ")}`]),
      ];
      if (said.length > 0) d.log.info(`config reloaded: ${said.join("; ")}`);
    };
    const file = mark(d.config.dir);
    fs.mkdirSync(d.config.dir, { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({ pid: process.pid, started: d.clock.now() }),
    );
    const unwatch = d.watch(reload);
    await stopped(d.run.signal);
    unwatch();
    await Promise.all(runs).finally(() => fs.rmSync(file, { force: true }));
  }

  export const def = (d: Deps): Cli => ({
    name: "spigot-daemon",
    description:
      "Keep every source in the config current, each on its own interval, and take up changes to the config as they are saved",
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
        await (a.once ? once(d) : serve(d));
      }),
  });
}
