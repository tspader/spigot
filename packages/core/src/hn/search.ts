import { Fail } from "../fail";
import { Search as Core } from "../search";
import { Snippet } from "../snippet";
import type { Store } from "../store";

export namespace Search {
  export type Story = {
    id: Store.Id;
    type: string | null;
    by: string | null;
    time: number | null;
    title: string | null;
    link: string | null;
    score: number | null;
    descendants: number | null;
    dead: number;
    deleted: number;
    snippet: Snippet.Line | null;
  };

  export type Hit = Core.Hit;

  export type Group = {
    thread: Store.Id | null;
    story: Story | null;
    hits: Hit[];
    total: number;
  };

  export type Stories = { rows: Story[]; total: number };

  export type Comments = { groups: Group[]; total: number; threads: number };

  export type Filter = { query: string; limit: number; since?: number };

  export type StoryOptions = Filter & {
    sort: "top" | "new";
    min: number;
    dead: boolean;
  };

  export type CommentOptions = Filter & {
    sort: "top" | "rank" | "new";
    in?: Store.Id;
  };

  export const defaults = { ...Core.defaults, min: 0 };

  // A row missing from items is live and unscored: the index is what was
  // said, items only what HN thinks of it since.
  const story = `t.id, i.type, t.author as by, t.time, t.title, t.link, i.score, i.descendants,
    coalesce(i.dead, 0) as dead, coalesce(i.deleted, 0) as deleted`;

  type Row = Omit<Story, "snippet"> & { key: number; total: number };

  const sorts = {
    top: "coalesce(i.score, 0) desc, t.time desc, t.id desc",
    new: "t.time desc, t.id desc",
  };

  // The + keeps the source's keys out of the plan so the match always drives:
  // driving off them would probe the full-text index for every row it holds.
  export function stories(at: Store.Scope, o: StoryOptions): Stories {
    const match = Core.query(o.query);
    Core.check(at.db, "threads_fts", match);
    const rows = at.db
      .query<
        Row,
        {
          match: string;
          source: number;
          since: number | null;
          min: number;
          dead: boolean;
          limit: number;
        }
      >(
        `select t.key, ${story}, count(*) over () as total
         from threads_fts
         join threads t on t.key = threads_fts.rowid
         left join hn.items i on i.id = t.id
         where threads_fts match $match and +t.source = $source
           and ($since is null or t.time >= $since)
           and coalesce(i.score, 0) >= $min
           and ($dead or (coalesce(i.dead, 0) = 0 and coalesce(i.deleted, 0) = 0))
         order by ${sorts[o.sort]}
         limit $limit`,
      )
      .all({
        match,
        source: at.source,
        since: o.since ?? null,
        min: o.min,
        dead: o.dead,
        limit: o.limit,
      });
    const text = at.db.query<
      { text: string | null },
      { match: string; key: number }
    >(Snippet.query("threads_fts", 1));
    return {
      rows: rows.map(({ key, total: _, ...row }) => {
        const found = text.get({ match, key })?.text ?? null;
        return {
          ...row,
          snippet: Snippet.marked(found) ? Snippet.line(found) : null,
        };
      }),
      total: rows[0]?.total ?? 0,
    };
  }

  type Match = {
    key: number;
    id: Store.Id;
    thread: Store.Id | null;
    by: string | null;
    time: number | null;
    replies: number;
    found: number;
    total: number;
    threads: number;
  };

  const orders = {
    top: "replies desc, rank, time desc, id desc",
    rank: "rank, time desc, id desc",
    new: "time desc, id desc",
  };

  // A story's thread is its own id; a comment's is its story's, or itself
  // when its story is not known; a story held only through its comments
  // still has them.
  function thread(at: Store.Scope, id: Store.Id): Store.Id {
    const row = at.db
      .query<{ thread: Store.Id | null }, { source: number; id: Store.Id }>(
        `select coalesce(
           (select id from threads where source = $source and id = $id),
           (select coalesce(thread, id) from messages where source = $source and id = $id),
           (select thread from messages where source = $source and thread = $id limit 1)
         ) as thread`,
      )
      .get({ source: at.source, id });
    const found = row?.thread ?? null;
    Fail.must(found !== null, "not-found", { what: "thread", id });
    return found;
  }

  function head(at: Store.Scope): (thread: Store.Id | null) => Story | null {
    const get = at.db.query<
      Omit<Story, "snippet">,
      { source: number; thread: Store.Id }
    >(
      `select ${story}
       from threads t left join hn.items i on i.id = t.id
       where t.source = $source and t.id = $thread`,
    );
    return (thread) => {
      const row =
        thread === null ? null : get.get({ source: at.source, thread });
      return row === null ? null : { ...row, snippet: null };
    };
  }

  export function comments(at: Store.Scope, o: CommentOptions): Comments {
    const match = Core.query(o.query);
    Core.check(at.db, "messages_fts", match);
    const scope = o.in === undefined ? null : thread(at, o.in);
    const order = orders[o.sort];
    const rows = at.db
      .query<
        Match,
        {
          match: string;
          source: number;
          thread: Store.Id | null;
          since: number | null;
          per: number;
          limit: number;
        }
      >(
        `with hits as (
           select m.key, m.id, m.thread, m.author as by, m.time,
             coalesce(json_array_length(i.kids), 0) as replies, messages_fts.rank as rank
           from messages_fts
           join messages m on m.key = messages_fts.rowid
           left join hn.items i on i.id = m.id
           where messages_fts match $match and +m.source = $source ${scope === null ? "" : Core.within}
             and ($since is null or m.time >= $since)
             and coalesce(i.dead, 0) = 0 and coalesce(i.deleted, 0) = 0
         ),
         ranked as (
           select *, row_number() over (partition by thread order by ${order}) as nth,
             count(*) over (partition by thread) as found
           from hits
         ),
         counted as (
           select *, count(*) over () as total, sum(nth = 1) over () as threads
           from ranked
         )
         select key, id, thread, by, time, replies, found, total, threads
         from counted where nth <= $per
         order by ${order}
         limit $limit`,
      )
      .all({
        match,
        source: at.source,
        thread: scope,
        since: o.since ?? null,
        per: scope === null ? defaults.per : o.limit,
        limit: o.limit,
      });
    const text = at.db.query<
      { text: string | null },
      { match: string; key: number }
    >(Snippet.query("messages_fts", 0));
    const lead = head(at);
    const groups = new Map<Store.Id | null, Group>();
    for (const row of rows) {
      const group = groups.get(row.thread) ?? {
        thread: row.thread,
        story: lead(row.thread),
        hits: [],
        total: row.found,
      };
      group.hits.push({
        id: row.id,
        by: row.by,
        time: row.time,
        replies: row.replies,
        snippet: Snippet.line(text.get({ match, key: row.key })?.text ?? ""),
      });
      groups.set(row.thread, group);
    }
    return {
      groups: [...groups.values()],
      total: rows[0]?.total ?? 0,
      threads: rows[0]?.threads ?? 0,
    };
  }
}
