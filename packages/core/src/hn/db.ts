import fs from "fs";
import { Fail } from "../fail";
import type { Run } from "../run";
import { Store } from "../store";

export namespace Db {
  export type Files = Pick<Run.Source, "name" | "index" | "file">;

  // The index is main because every query starts from its full-text tables
  // or keys; the provider's items join in by primary key as hn.items. An
  // attached file is opened read-only like the index.
  export function open(at: Files): Store.Scope {
    Fail.must(fs.existsSync(at.file), "no-db", { file: at.file });
    const db = Store.read(at.index);
    try {
      db.query<unknown, [string]>("attach database ? as hn").run(at.file);
      return Store.find(db, at.name);
    } catch (error) {
      db.close();
      throw error;
    }
  }
}
