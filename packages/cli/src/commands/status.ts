import fs from "fs";
import type { Command } from "@spader/zargs";
import { Store } from "@spigot/core/store";
import { Render } from "../render";
import { Shared } from "../shared";
import { Daemon } from "./daemon";
import { Sources } from "./source";

export namespace Status {
  // A signal of 0 only asks whether the process is there; one that is not
  // ours to signal is there all the same.
  function alive(pid: number): boolean {
    const sent = Shared.attempt(() => process.kill(pid, 0));
    return sent.ok || (sent.error as { code?: string }).code === "EPERM";
  }

  function daemon(dir: string, now: number): string {
    const file = Daemon.mark(dir);
    if (!fs.existsSync(file)) return "not running";
    const read = Shared.attempt(() =>
      Daemon.Mark.parse(JSON.parse(fs.readFileSync(file, "utf8"))),
    );
    if (!read.ok) return `not running (${file} is unreadable)`;
    const m = read.value;
    return alive(m.pid)
      ? `running · pid ${m.pid} · up ${Render.span(now - m.started)}`
      : `not running (pid ${m.pid} is gone)`;
  }

  export const command = (d: Shared.Deps): Command => ({
    description:
      "Show whether the daemon is running, and which sources are failing or have never caught up",
    handler: () =>
      Shared.guard(async () => {
        const now = d.clock.now();
        const sources = Object.values(d.config.sources).map((s) => ({
          name: s.name,
          sync: Sources.held(s).sync,
        }));
        const failing = sources.filter((s) => Store.failing(s.sync));
        const never = sources.filter((s) => s.sync.synced === null);
        const last = sources
          .filter((s) => s.sync.synced !== null)
          .toSorted((a, b) => b.sync.synced! - a.sync.synced!)[0];
        Shared.fields([
          ["daemon", daemon(d.config.dir, now)],
          [
            "sources",
            [
              Shared.count(sources.length),
              ...(failing.length === 0 ? [] : [`${failing.length} failing`]),
              ...(never.length === 0
                ? []
                : [`${never.length} never caught up`]),
            ].join(" · "),
          ],
          ...(last === undefined
            ? []
            : [
                [
                  "last sync",
                  `${last.name} ${Render.ago(now, last.sync.synced)}`,
                ],
              ]),
          ...failing.map((s) => [
            "failing",
            `${s.name}: ${s.sync.error} (${Render.ago(now, s.sync.failed)})`,
          ]),
          ...(never.length === 0
            ? []
            : [["never caught up", never.map((s) => s.name).join(", ")]]),
        ]);
      }),
  });
}
