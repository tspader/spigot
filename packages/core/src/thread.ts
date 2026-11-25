import { Fail } from "./fail";
import type { Store } from "./store";

export namespace Thread {
  export type Head = {
    id: Store.Id;
    container: string | null;
    by: string | null;
    time: number | null;
    title: string | null;
    text: string | null;
    link: string | null;
    score: number | null;
    hidden: number;
    deleted: number;
  };

  export type Post = {
    id: Store.Id;
    parent: Store.Id | null;
    by: string | null;
    time: number | null;
    text: string | null;
    hidden: number;
    deleted: number;
  };

  export type Node = { post: Post; children: Node[]; size: number };

  export type At = { thread: Store.Id } | { message: Store.Id };

  // A flat thread is one where no message answers another, as in a chat
  // topic, so a message's replies are read as the messages after it.
  export type Tree = {
    thread: Store.Id | null;
    head: Head | null;
    path: Post[];
    focus: Post | null;
    replies: Node[];
    flat: boolean;
  };

  // Hidden shows the replies their source hides.
  export type Options = {
    limit: number;
    depth: number;
    after?: Store.Id;
    hidden: boolean;
  };

  export const defaults: Options = { limit: 50, depth: 3, hidden: false };

  export type Row = {
    post: Post;
    depth: number;
    replies: number;
    folded: number;
  };

  // Hidden counts the replies left out because their source hides them.
  export type Window = {
    thread: Store.Id | null;
    head: Head | null;
    path: Post[];
    focus: Post | null;
    replies: number;
    rows: Row[];
    offset: number;
    total: number;
    next: Store.Id | null;
    hidden: number;
    flat: boolean;
  };

  type Line = Post & { thread: Store.Id | null; rank: number | null };

  type Key = { source: number; id: Store.Id };

  const said = `m.id, m.thread, m.parent, a.name as by, m.time, m.text,
    coalesce(f.hidden, 0) as hidden, coalesce(f.deleted, 0) as deleted, f.rank as rank`;

  const post = `select ${said}
    from messages m
    left join messages_facts f on f.key = m.key
    left join authors a on a.source = m.source and a.id = m.author`;

  // The index keeps what a row said before its source deleted it; none of
  // that is shown.
  const lead = (at: Store.Scope, id: Store.Id): Head | null => {
    const head = at.db
      .query<Head, Key>(
        `select t.id, c.name as container, a.name as by, t.time, t.title, t.text, t.link,
           f.score as score, coalesce(f.hidden, 0) as hidden, coalesce(f.deleted, 0) as deleted
         from threads t
         left join threads_facts f on f.key = t.key
         left join containers c on c.source = t.source and c.id = t.container
         left join authors a on a.source = t.source and a.id = t.author
         where t.source = $source and t.id = $id`,
      )
      .get({ source: at.source, id });
    return head === null || head.deleted === 0
      ? head
      : { ...head, by: null, title: null, text: null, link: null };
  };

  const one = (at: Store.Scope, id: Store.Id) =>
    at.db
      .query<Line, Key>(`${post} where m.source = $source and m.id = $id`)
      .get({ source: at.source, id });

  const family = (at: Store.Scope, id: Store.Id) =>
    at.db
      .query<Line, Key>(`${post} where m.source = $source and m.thread = $id`)
      .all({ source: at.source, id });

  // A message outside any thread brings the messages it answers and its
  // replies. The cross joins keep each step on an index lookup per row.
  const kin = (at: Store.Scope, id: Store.Id) =>
    at.db
      .query<Line, Key>(
        `with recursive
           down(id) as (
             select $id
             union select m.id from down cross join messages m on m.source = $source and m.parent = down.id
           ),
           up(id) as (
             select parent from messages where source = $source and id = $id
             union select m.parent from up cross join messages m on m.source = $source and m.id = up.id
           ),
           kin(id) as (select id from down union select id from up)
         select ${said}
         from kin cross join messages m on m.source = $source and m.id = kin.id
         left join messages_facts f on f.key = m.key
         left join authors a on a.source = m.source and a.id = m.author`,
      )
      .all({ source: at.source, id });

  type Value = Store.Id | null;

  // The order SQLite gives: nulls, then numbers, then text.
  const order = (a: Value, b: Value): number =>
    a === b
      ? 0
      : a === null
        ? -1
        : b === null
          ? 1
          : typeof a !== typeof b
            ? typeof a === "number"
              ? -1
              : 1
            : a < b
              ? -1
              : 1;

  const compare = (a: Post, b: Post) =>
    order(a.time, b.time) || order(a.id, b.id);

  // The replies to a parent run in the order their source gives them; one it
  // gave no place follows those, by time.
  const place = (a: Line, b: Line) =>
    (a.rank === null ? 1 : 0) - (b.rank === null ? 1 : 0) ||
    (a.rank ?? 0) - (b.rank ?? 0) ||
    compare(a, b);

  const strip = ({ thread: _, rank: __, ...post }: Line): Post =>
    post.deleted === 0 ? post : { ...post, by: null, text: null };

  const leaf = (line: Line): Node => ({
    post: strip(line),
    children: [],
    size: 0,
  });

  function grow(lines: Line[]): (line: Line) => Node {
    const kids = Map.groupBy(
      lines.filter((line) => line.parent !== null),
      (line) => line.parent!,
    );
    const seen = new Set<Store.Id>();
    const node = (line: Line): Node => {
      seen.add(line.id);
      const children = (kids.get(line.id) ?? [])
        .filter((kid) => !seen.has(kid.id))
        .toSorted(place)
        .map(node);
      return {
        post: strip(line),
        children,
        size: children.reduce((n, child) => n + 1 + child.size, 0),
      };
    };
    return node;
  }

  function lineage(
    lines: Map<Store.Id, Line>,
    line: Line,
    seen: Set<Store.Id>,
  ): Post[] {
    const parent = line.parent === null ? undefined : lines.get(line.parent);
    if (parent === undefined || seen.has(parent.id)) return [];
    seen.add(parent.id);
    return [...lineage(lines, parent, seen), strip(parent)];
  }

  const first = (lines: Line[]): number | null =>
    lines.reduce<number | null>(
      (min, line) =>
        line.time === null || (min !== null && min <= line.time)
          ? min
          : line.time,
      null,
    );

  const dated = (head: Head | null, lines: Line[]): Head | null =>
    head === null ? null : { ...head, time: head.time ?? first(lines) };

  const flat = (lines: Line[]) => lines.every((line) => line.parent === null);

  function whole(at: Store.Scope, id: Store.Id): Tree {
    const head = lead(at, id);
    const lines = family(at, id);
    Fail.must(head !== null || lines.length > 0, "not-found", {
      what: "thread",
      id,
    });
    const held = new Set(lines.map((line) => line.id));
    const node = grow(lines);
    return {
      thread: id,
      head: dated(head, lines),
      path: [],
      focus: null,
      replies: lines
        .filter((line) => line.parent === null || !held.has(line.parent))
        .toSorted(place)
        .map(node),
      flat: flat(lines),
    };
  }

  function around(at: Store.Scope, id: Store.Id): Tree {
    const focus = one(at, id);
    Fail.must(focus !== null, "not-found", { what: "message", id });
    const thread = focus.thread;
    const lines = thread === null ? kin(at, id) : family(at, thread);
    const chat = thread !== null && flat(lines);
    const sorted = lines.toSorted(compare);
    const here = sorted.findIndex((line) => line.id === id);
    return {
      thread,
      head: thread === null ? null : dated(lead(at, thread), lines),
      path: lineage(
        new Map(lines.map((line) => [line.id, line])),
        focus,
        new Set([id]),
      ),
      focus: strip(focus),
      replies: chat
        ? sorted.slice(here + 1).map(leaf)
        : grow(lines)(focus).children,
      flat: chat,
    };
  }

  export const load = (at: Store.Scope, to: At): Tree =>
    "thread" in to ? whole(at, to.thread) : around(at, to.message);

  // A hidden reply goes with everything under it; a deleted one stays only
  // to hold up the replies still shown.
  function prune(node: Node, o: Options, left: { n: number }): Node | null {
    if (node.post.hidden === 1 && !o.hidden) {
      left.n += 1 + node.size;
      return null;
    }
    const children = node.children.flatMap(
      (child) => prune(child, o, left) ?? [],
    );
    if (node.post.deleted === 1 && children.length === 0) return null;
    return {
      post: node.post,
      children,
      size: children.reduce((n, child) => n + 1 + child.size, 0),
    };
  }

  function flatten(nodes: Node[], depth: number, max: number): Row[] {
    return nodes.flatMap((node) => {
      const folded = max > 0 && depth >= max ? node.size : 0;
      const row = { post: node.post, depth, replies: node.size, folded };
      return folded > 0 || node.children.length === 0
        ? [row]
        : [row, ...flatten(node.children, depth + 1, max)];
    });
  }

  export function window(tree: Tree, o: Options): Window {
    const left = { n: 0 };
    const kept = tree.replies.flatMap((node) => prune(node, o, left) ?? []);
    const stream = flatten(kept, 1, o.depth);
    const at =
      o.after === undefined
        ? -1
        : stream.findIndex((row) => row.post.id === o.after);
    Fail.must(o.after === undefined || at !== -1, "not-in-thread", {
      id: o.after ?? 0,
    });
    const offset = at + 1;
    const rows = stream.slice(offset, offset + o.limit);
    return {
      thread: tree.thread,
      head: tree.head,
      path: tree.path,
      focus: tree.focus,
      replies: kept.reduce((n, node) => n + 1 + node.size, 0),
      rows,
      offset,
      total: stream.length,
      next: offset + rows.length < stream.length ? rows.at(-1)!.post.id : null,
      hidden: left.n,
      flat: tree.flat,
    };
  }
}
