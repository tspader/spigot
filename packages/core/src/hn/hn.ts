import { z } from "zod";
import { Provider } from "../provider";
import { State } from "../state";
import type { Store } from "../store";
import { Api } from "./api";
import { Text } from "./text";

export namespace Hn {
  export const Config = z.strictObject({
    api: z.url().default("https://hacker-news.firebaseio.com/v0"),
    from: z.number().int().positive().default(1),
    settle: z.number().nonnegative().default(2),
  });
  export type Config = z.infer<typeof Config>;

  export type Options = { chunk: number; concurrency: number };

  export const defaults: Options = { chunk: 200, concurrency: 8 };

  export const tables = `
create table if not exists items (
  id          integer primary key,
  type        text,
  time        integer,
  parent      integer,
  root        integer,
  score       integer,
  descendants integer,
  kids        text,
  dead        integer not null default 0,
  deleted     integer not null default 0
);
`;

  export type Row = {
    id: number;
    type: string | null;
    time: number | null;
    parent: number | null;
    root: number | null;
    score: number | null;
    descendants: number | null;
    kids: string | null;
    dead: number;
    deleted: number;
  };

  const columns = [
    "type",
    "time",
    "parent",
    "root",
    "score",
    "descendants",
    "kids",
    "dead",
    "deleted",
  ];

  const put = `insert or replace into items (id, ${columns.join(", ")})
  values ($id, ${columns.map((c) => `$${c}`).join(", ")})`;

  type Fresh = Pick<
    Row,
    "id" | "score" | "descendants" | "kids" | "dead" | "deleted"
  >;

  const update = `update items
  set score = $score, descendants = $descendants, kids = $kids, dead = $dead, deleted = $deleted
  where id = $id`;

  const fresh = (r: Row): Fresh => ({
    id: r.id,
    score: r.score,
    descendants: r.descendants,
    kids: r.kids,
    dead: r.dead,
    deleted: r.deleted,
  });

  const threads = ["story", "job", "poll"];

  const messages = ["comment", "pollopt"];

  const is = (types: string[], type: string | null | undefined) =>
    type !== null && type !== undefined && types.includes(type);

  const blank = (text: string | undefined) =>
    text === undefined || text === "" ? null : text;

  const flag = (value: boolean | undefined) => (value === true ? 1 : 0);

  const empty = (id: number): Row => ({
    id,
    type: null,
    time: null,
    parent: null,
    root: null,
    score: null,
    descendants: null,
    kids: null,
    dead: 0,
    deleted: 0,
  });

  const row = (item: Api.Item, root: number | null): Row => ({
    id: item.id,
    type: item.type ?? null,
    time: item.time ?? null,
    parent: item.parent ?? item.poll ?? null,
    root,
    score: item.score ?? null,
    descendants: item.descendants ?? null,
    kids: item.kids === undefined ? null : JSON.stringify(item.kids),
    dead: flag(item.dead),
    deleted: flag(item.deleted),
  });

  type Node = { id: number; type: string | null; root: number | null };

  type Up = (id: number) => Node | null;

  function root(item: Api.Item, up: Up): number | null {
    if (is(threads, item.type)) return item.id;
    const parent = item.parent ?? item.poll;
    const above = parent === undefined ? null : up(parent);
    if (above === null) return null;
    return is(threads, above.type) ? above.id : above.root;
  }

  function rows(item: Api.Item, r: Row): Store.Batch {
    const by = blank(item.by);
    const time = r.time === null ? null : r.time * 1000;
    const text = blank(Text.plain(item.text ?? ""));
    const authors = by === null ? [] : [{ id: by, name: by, bot: 0 }];
    if (is(threads, r.type))
      return {
        authors,
        threads: [
          {
            id: r.id,
            container: null,
            author: by,
            time,
            title: blank(item.title),
            text,
            link: blank(item.url),
          },
        ],
      };
    if (is(messages, r.type))
      return {
        authors,
        messages: [
          {
            id: r.id,
            thread: r.root,
            parent: r.parent,
            author: by,
            time,
            text,
          },
        ],
      };
    return {};
  }

  type Got = { id: number; item: Api.Item | null };

  type Read = { rows: Row[]; batch: Store.Rows };

  // Ids go in ascending order, so a parent earlier in the same chunk is
  // found here before the chunk's rows are written.
  function read(got: Got[], up: Up): Read {
    const out: Read = {
      rows: [],
      batch: { containers: [], authors: [], threads: [], messages: [] },
    };
    const seen = new Map<number, Node>();
    const find = (id: number) => seen.get(id) ?? up(id);
    for (const { id, item } of got.toSorted((a, b) => a.id - b.id)) {
      const r = item === null ? empty(id) : row(item, root(item, find));
      seen.set(id, r);
      out.rows.push(r);
      if (item === null) continue;
      const b = rows(item, r);
      out.batch.authors.push(...(b.authors ?? []));
      out.batch.threads.push(...(b.threads ?? []));
      out.batch.messages.push(...(b.messages ?? []));
    }
    return out;
  }

  async function pool<T, R>(
    inputs: T[],
    width: number,
    fn: (input: T) => Promise<R>,
  ): Promise<R[]> {
    const out: R[] = new Array(inputs.length);
    const state = { next: 0, failed: false };
    const worker = async () => {
      while (state.next < inputs.length && !state.failed) {
        const i = state.next++;
        out[i] = await fn(inputs[i]!).catch((error: unknown) => {
          state.failed = true;
          throw error;
        });
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(width, inputs.length) }, worker),
    );
    return out;
  }

  const items = (ctx: Provider.Ctx<Config>, ids: number[], o: Options) =>
    pool(
      ids,
      o.concurrency,
      async (id): Promise<Got> => ({
        id,
        item: await Api.item(ctx.http, ctx.config.api, id),
      }),
    );

  const range = (lo: number, hi: number): number[] =>
    Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);

  const Mark = z.number().int().nonnegative();

  // Each value is the last id its pass has finished.
  const held = (ctx: Provider.Ctx<Config>, key: "head" | "settled") => {
    const text = State.get(ctx.db, key);
    return text === null ? ctx.config.from - 1 : Mark.parse(JSON.parse(text));
  };

  async function head(ctx: Provider.Ctx<Config>, o: Options): Promise<void> {
    const top = await Api.maxitem(ctx.http, ctx.config.api);
    const up = ctx.db.query<Node, [number]>(
      "select id, type, root from items where id = ?",
    );
    const write = ctx.db.query<unknown, Row>(put);
    const state = { at: held(ctx, "head") };
    while (state.at < top && !ctx.signal.aborted) {
      const ids = range(state.at + 1, Math.min(state.at + o.chunk, top));
      const { rows, batch } = read(await items(ctx, ids, o), (id) =>
        up.get(id),
      );
      ctx.emit(batch);
      state.at = ids.at(-1)!;
      ctx.db.transaction(() => {
        for (const r of rows) write.run(r);
        State.set(ctx.db, "head", JSON.stringify(state.at));
      })();
    }
  }

  const day = 86_400;

  type Due = { id: number; type: string | null; time: number | null };

  // An id the api had nothing for has no time of its own; ids ascend with
  // time, so it is as old as the next item that has one.
  const due = `select id, type, coalesce(time, (
    select time from items later
    where later.id > items.id and later.time is not null
    order by later.id limit 1
  )) as time
  from items where id > ? order by id limit ?`;

  // The api can answer a brand-new id with nothing and serve the item later.
  // Nothing was emitted for such an id, so its second read is its first: the
  // item is emitted and its whole row written.
  async function second(ctx: Provider.Ctx<Config>, o: Options): Promise<void> {
    const cutoff = ctx.clock.now() / 1000 - ctx.config.settle * day;
    const page = ctx.db.query<Due, [number, number]>(due);
    const up = ctx.db.query<Node, [number]>(
      "select id, type, root from items where id = ?",
    );
    const write = ctx.db.query<unknown, Row>(put);
    const refresh = ctx.db.query<unknown, Fresh>(update);
    const state = { at: held(ctx, "settled"), more: true };
    while (state.more && !ctx.signal.aborted) {
      const rows = page.all(state.at, o.chunk);
      const young = rows.findIndex((r) => r.time === null || r.time > cutoff);
      const old = young === -1 ? rows : rows.slice(0, young);
      state.more = young === -1 && rows.length === o.chunk;
      if (old.length === 0) return;
      const missed = new Set(
        old.filter((r) => r.type === null).map((r) => r.id),
      );
      const got = await items(
        ctx,
        old.map((r) => r.id),
        o,
      );
      const late = read(
        got.filter((g) => g.item !== null && missed.has(g.id)),
        (id) => up.get(id),
      );
      if (late.rows.length > 0) ctx.emit(late.batch);
      state.at = old.at(-1)!.id;
      ctx.db.transaction(() => {
        for (const r of late.rows) write.run(r);
        for (const { id, item } of got)
          if (item !== null && !missed.has(id))
            refresh.run(fresh(row(item, null)));
        State.set(ctx.db, "settled", JSON.stringify(state.at));
      })();
    }
  }

  export const provider = (o: Options = defaults): Provider.Provider<Config> =>
    Provider.define({
      name: "hn",
      config: Config,
      // Firebase publishes no limit and sends no quota headers. At 10ms a
      // day of HN, about 26,000 requests over both passes, takes 4-5 minutes.
      pace: { gap: 10, keep: 0 },

      async run(ctx) {
        ctx.db.exec(tables);
        await head(ctx, o);
        await second(ctx, o);
      },

      link: (_, at) =>
        `https://news.ycombinator.com/item?id=${at.message ?? at.thread}`,
    });
}
