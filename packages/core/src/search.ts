import type { Database } from "bun:sqlite";
import { Fail } from "./fail";
import { Snippet } from "./snippet";
import { Store } from "./store";

export namespace Search {
  export type Head = {
    source: string;
    id: Store.Id;
    container: string | null;
    by: string | null;
    time: number | null;
    title: string | null;
    link: string | null;
    score: number | null;
    hidden: number;
    deleted: number;
    replies: number;
    snippet: Snippet.Line | null;
  };

  export type Hit = {
    id: Store.Id;
    by: string | null;
    time: number | null;
    hidden: number;
    deleted: number;
    replies: number;
    snippet: Snippet.Line;
  };

  export type Group = {
    source: string;
    thread: Store.Id | null;
    head: Head | null;
    hits: Hit[];
    total: number;
  };

  export type Threads = { rows: Head[]; total: number };

  export type Messages = { groups: Group[]; total: number; threads: number };

  // Since is the first moment wanted and until the first one not, so two
  // spans that meet at a date share nothing. Hidden lets in what a source
  // hides or has deleted.
  export type Filter = {
    query: string;
    limit: number;
    since?: number;
    until?: number;
    bots: boolean;
    hidden: boolean;
    sources?: string[];
  };

  export type ThreadOptions = Filter & {
    sort: "top" | "rank" | "new";
    min?: number;
  };

  export type In = { source: string; thread: Store.Id };

  export type MessageOptions = Filter & {
    sort: "top" | "rank" | "new";
    in?: In;
  };

  export const defaults = { limit: 20, per: 3 };

  const days = { d: 1, w: 7, m: 30, y: 365 } as const;

  export function since(raw: string, now: number): number {
    const span = /^(\d+)([dwmy])$/.exec(raw);
    const date = /^\d{4}(-\d{2}){0,2}$/.test(raw) ? Date.parse(raw) : NaN;
    const ms =
      span === null
        ? date
        : now - Number(span[1]) * days[span[2] as keyof typeof days] * 86400000;
    Fail.must(!Number.isNaN(ms), "bad-since", { since: raw });
    return ms;
  }

  export const query = (raw: string): string =>
    raw
      .split(/("[^"]*")/)
      .map((part, i) =>
        i % 2 === 1
          ? part
          : part
              .replace(/\b(and|or|not)\b/gi, (op) => op.toUpperCase())
              .replace(/\bnear\s*\(/gi, "NEAR("),
      )
      .join("");

  function fault(fn: () => unknown): string | null {
    try {
      fn();
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  function check(db: Database, table: string, match: string): void {
    const reason = fault(() =>
      db
        .query(`select rowid from ${table} where ${table} match ? limit 1`)
        .get(match),
    );
    Fail.must(reason === null, "bad-query", {
      query: match,
      reason: reason ?? "",
    });
  }

  const names = (db: Database): Map<number, string> =>
    new Map(Store.sources(db).map((s) => [s.id, s.name]));

  const only = (db: Database, sources?: string[]): string | null =>
    sources === undefined
      ? null
      : JSON.stringify(sources.map((name) => Store.find(db, name).source));

  const size = (at: string) =>
    `(select count(*) from messages m where m.source = ${at}.source and m.thread = ${at}.id)`;

  // The replies held to a message. Where its source has said how many it
  // counts, that stands instead and nothing is counted.
  const replies = (at: string) =>
    `(select count(*) from messages r where r.source = ${at}.source and r.parent = ${at}.id)`;

  // A thread without a time of its own (a chat topic) starts at its first message.
  const start = (at: string) =>
    `coalesce(${at}.time, (select min(m.time) from messages m where m.source = ${at}.source and m.thread = ${at}.id))`;

  type Row = Omit<Head, "source" | "snippet"> & {
    key: number;
    source: number;
    total: number;
  };

  type Params = {
    match: string;
    sources: string | null;
    since: number | null;
    until: number | null;
    hidden: boolean;
    limit: number;
  };

  // Bots are few and most sources have none, so a search asks who wrote each
  // match only where its sources have any to leave out.
  function human(db: Database, o: Filter, sources: string | null, at: string) {
    if (o.bots) return "";
    const any = db
      .query<{ any: number }, { sources: string | null }>(
        `select exists (
           select 1 from authors where bot = 1
             and ($sources is null or source in (select value from json_each($sources)))
         ) as any`,
      )
      .get({ sources });
    return any?.any === 1
      ? `and not exists (select 1 from authors a
           where a.source = ${at}.source and a.id = ${at}.author and a.bot = 1)`
      : "";
  }

  // What a source says of a row, where it has said anything.
  const facts = (at: string) =>
    `coalesce(${at}.hidden, 0) as hidden, coalesce(${at}.deleted, 0) as deleted`;

  const shown = (at: string) =>
    `($hidden or (coalesce(${at}.hidden, 0) = 0 and coalesce(${at}.deleted, 0) = 0))`;

  const sorts = {
    top: "top desc, time desc, key desc",
    rank: "rank, time desc, key desc",
    new: "time desc, key desc",
  };

  // The top threads are the ones their source scores highest, or where it
  // keeps no score, the ones with the most messages. Counting those for every
  // match, like asking the index how well each one matches, is only worth it
  // when the order needs it.
  export function threads(db: Database, o: ThreadOptions): Threads {
    const match = query(o.query);
    check(db, "threads_fts", match);
    const top = o.sort === "top";
    const order = sorts[o.sort];
    const sources = only(db, o.sources);
    const rows = db
      .query<Row, Params & { min: number | null }>(
        `with hits as (
           select t.key, t.source, t.id, t.container, t.author, t.title, t.link, ${start("t")} as time,
             f.score as score, ${facts("f")},
             ${o.sort === "rank" ? "threads_fts.rank" : "0"} as rank
           from threads_fts join threads t on t.key = threads_fts.rowid
           left join threads_facts f on f.key = t.key
           where threads_fts match $match
             and ($sources is null or t.source in (select value from json_each($sources)))
             ${human(db, o, sources, "t")}
             and ${shown("f")}
             and ($min is null or coalesce(f.score, 0) >= $min)
         ),
         kept as (
           select *, ${top ? `coalesce(score, ${size("hits")})` : "0"} as top, count(*) over () as total
           from hits
           where ($since is null or time >= $since) and ($until is null or time < $until)
           order by ${order}
           limit $limit
         )
         select k.key, k.source, k.id, c.name as container, a.name as by, k.time, k.title, k.link,
           k.score, k.hidden, k.deleted, ${size("k")} as replies, k.total
         from kept k
         left join containers c on c.source = k.source and c.id = k.container
         left join authors a on a.source = k.source and a.id = k.author
         order by ${order}`,
      )
      .all({
        match,
        sources,
        since: o.since ?? null,
        until: o.until ?? null,
        hidden: o.hidden,
        min: o.min ?? null,
        limit: o.limit,
      });
    const text = db.query<
      { text: string | null },
      { match: string; key: number }
    >(Snippet.query("threads_fts", 1));
    const source = names(db);
    return {
      rows: rows.map(({ key, total: _, ...row }) => {
        const found = text.get({ match, key })?.text ?? null;
        return {
          ...row,
          source: source.get(row.source) ?? "?",
          snippet: Snippet.marked(found) ? Snippet.line(found) : null,
        };
      }),
      total: rows[0]?.total ?? 0,
    };
  }

  type Match = {
    key: number;
    source: number;
    id: Store.Id;
    thread: Store.Id | null;
    by: string | null;
    time: number | null;
    hidden: number;
    deleted: number;
    replies: number;
    found: number;
    total: number;
    threads: number;
  };

  const orders = {
    top: "replies desc, rank, time desc, key desc",
    rank: "rank, time desc, key desc",
    new: "time desc, key desc",
  };

  // Within one thread the match still drives and the thread's keys only
  // filter it: probing the index by rowid instead would make bm25 reread the
  // term's whole doclist for every message. The + keeps the planner from
  // turning the filter into those probes.
  const within = `and +messages_fts.rowid in
    (select key from messages where source = $source and thread = $thread)`;

  function held(db: Database, source: number, thread: Store.Id): boolean {
    const row = db
      .query<{ held: number }, { source: number; thread: Store.Id }>(
        `select exists (select 1 from threads where source = $source and id = $thread)
           or exists (select 1 from messages where source = $source and thread = $thread) as held`,
      )
      .get({ source, thread });
    return row?.held === 1;
  }

  function head(
    db: Database,
    source: Map<number, string>,
  ): (source: number, thread: Store.Id) => Head | null {
    const get = db.query<
      Omit<Head, "source" | "snippet">,
      { source: number; thread: Store.Id }
    >(
      `select t.id, c.name as container, a.name as by, ${start("t")} as time, t.title, t.link,
         f.score as score, ${facts("f")}, ${size("t")} as replies
       from threads t
       left join threads_facts f on f.key = t.key
       left join containers c on c.source = t.source and c.id = t.container
       left join authors a on a.source = t.source and a.id = t.author
       where t.source = $source and t.id = $thread`,
    );
    return (at, thread) => {
      const row = get.get({ source: at, thread });
      return row === null
        ? null
        : { ...row, source: source.get(at) ?? "?", snippet: null };
    };
  }

  export function messages(db: Database, o: MessageOptions): Messages {
    const match = query(o.query);
    check(db, "messages_fts", match);
    const scope =
      o.in === undefined
        ? null
        : { source: Store.find(db, o.in.source).source, thread: o.in.thread };
    Fail.must(
      scope === null || held(db, scope.source, scope.thread),
      "not-found",
      { what: "thread", id: o.in?.thread ?? "" },
    );
    const top = o.sort === "top";
    const order = orders[o.sort];
    const sources = only(db, o.sources);
    const writers = scope === null ? sources : JSON.stringify([scope.source]);
    const rows = db
      .query<
        Match,
        Params & { source: number | null; thread: Store.Id | null; per: number }
      >(
        `with hits as (
           select m.key, m.source, m.id, m.thread, m.author, m.time, ${facts("f")},
             ${o.sort === "new" ? "0" : "messages_fts.rank"} as rank,
             f.replies as said, ${top ? `coalesce(f.replies, ${replies("m")})` : "0"} as replies
           from messages_fts join messages m on m.key = messages_fts.rowid
           left join messages_facts f on f.key = m.key
           where messages_fts match $match ${scope === null ? "" : within}
             and ($sources is null or m.source in (select value from json_each($sources)))
             and ($since is null or m.time >= $since)
             and ($until is null or m.time < $until)
             ${human(db, o, writers, "m")}
             and ${shown("f")}
         ),
         ranked as (
           select *, row_number() over (partition by source, thread order by ${order}) as nth,
             count(*) over (partition by source, thread) as found
           from hits
         ),
         counted as (
           select *, count(*) over () as total, sum(nth = 1) over () as threads
           from ranked
         ),
         kept as (
           select * from counted where nth <= $per order by ${order} limit $limit
         )
         select k.key, k.source, k.id, k.thread, a.name as by, k.time, k.hidden, k.deleted,
           ${top ? "k.replies" : `coalesce(k.said, ${replies("k")})`} as replies, k.found, k.total, k.threads
         from kept k
         left join authors a on a.source = k.source and a.id = k.author
         order by ${order}`,
      )
      .all({
        match,
        sources,
        source: scope?.source ?? null,
        thread: scope?.thread ?? null,
        since: o.since ?? null,
        until: o.until ?? null,
        hidden: o.hidden,
        per: scope === null ? defaults.per : o.limit,
        limit: o.limit,
      });
    const text = db.query<
      { text: string | null },
      { match: string; key: number }
    >(Snippet.query("messages_fts", 0));
    const source = names(db);
    const lead = head(db, source);
    const groups = new Map<string, Group>();
    for (const row of rows) {
      const at = JSON.stringify([row.source, row.thread]);
      const group = groups.get(at) ?? {
        source: source.get(row.source) ?? "?",
        thread: row.thread,
        head: row.thread === null ? null : lead(row.source, row.thread),
        hits: [],
        total: row.found,
      };
      group.hits.push({
        id: row.id,
        by: row.by,
        time: row.time,
        hidden: row.hidden,
        deleted: row.deleted,
        replies: row.replies,
        snippet: Snippet.line(text.get({ match, key: row.key })?.text ?? ""),
      });
      groups.set(at, group);
    }
    return {
      groups: [...groups.values()],
      total: rows[0]?.total ?? 0,
      threads: rows[0]?.threads ?? 0,
    };
  }
}
