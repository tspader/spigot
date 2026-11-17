import type { Database } from "bun:sqlite";
import type { Clock } from "./clock";
import type { Http } from "./http";
import type { Raw } from "./raw";
import type { Store } from "./store";

export namespace Source {
  export type Ctx = { db: Database; http: Http.Options; clock: Clock.Source };

  export type Page = { entries: Raw.Entry[]; cursor: string | null };

  export type Fetch = (ctx: Ctx, cursor: string | null) => AsyncIterable<Page>;

  export type Normal = { rows: Store.Rows; bad: Raw.Bad[] };

  export type Source = {
    tail: Fetch;
    scan?: Fetch;
    normalize: (db: Database, entries: Raw.Entry[]) => Normal;
  };
}
