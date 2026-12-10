import fs from "fs";
import { Truncate, type Command } from "@spader/zargs";
import { Config } from "../config";
import { Render } from "../render";
import { Shared } from "../shared";

export namespace Indexes {
  export const command = (d: Shared.Deps): Command => ({
    description: "Show each index file, its size, and the sources it holds",
    handler: () =>
      Shared.guard(async () => {
        const files = Config.indexes(d.config);
        const held = (file: string) =>
          Object.values(d.config.sources)
            .filter((s) => s.index === file)
            .map((s) => s.name);
        Shared.print(
          Render.table(
            d.term,
            ["index", "size", "sources"],
            [
              files,
              files.map((file) =>
                fs.existsSync(file)
                  ? Shared.size(fs.statSync(file).size)
                  : "not created",
              ),
              files.map((file) => held(file).join(", ") || "none"),
            ],
            { truncate: [Truncate.Start, Truncate.None, Truncate.End] },
          ),
        );
      }),
  });
}
