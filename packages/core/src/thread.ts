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
  };

  export type Post = {
    id: Store.Id;
    parent: Store.Id | null;
    by: string | null;
    time: number | null;
    text: string | null;
  };

  export type Node<P extends Post = Post> = {
    post: P;
    children: Node<P>[];
    size: number;
  };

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

  export type Options = { limit: number; depth: number; after?: Store.Id };

  export const defaults: Options = { limit: 50, depth: 3 };

  export type Row<P extends Post = Post> = {
    post: P;
    depth: number;
    replies: number;
    folded: number;
  };

  export type Page<P extends Post = Post> = {
    replies: number;
    rows: Row<P>[];
    offset: number;
    total: number;
    next: Store.Id | null;
  };

  export type Window = Page & {
    thread: Store.Id | null;
    head: Head | null;
    path: Post[];
    focus: Post | null;
    flat: boolean;
  };

  export type Line = Post & { thread: Store.Id | null };

  type Key = { source: number; id: Store.Id };

  const post = `select m.id, m.thread, m.parent, a.name as by, m.time, m.text
    from messages m left join authors a on a.source = m.source and a.id = m.author`;

  const lead = (at: Store.Scope, id: Store.Id) =>
    at.db
      .query<Head, Key>(
        `select t.id, c.name as container, a.name as by, t.time, t.title, t.text, t.link
         from threads t
         left join containers c on c.source = t.source and c.id = t.container
         left join authors a on a.source = t.source and a.id = t.author
         where t.source = $source and t.id = $id`,
      )
      .get({ source: at.source, id });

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
         select m.id, m.thread, m.parent, a.name as by, m.time, m.text
         from kin cross join messages m on m.source = $source and m.id = kin.id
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

  export const compare = (a: Post, b: Post) =>
    order(a.time, b.time) || order(a.id, b.id);

  const strip = ({ thread: _, ...post }: Line): Post => post;

  const leaf = (line: Line): Node => ({
    post: strip(line),
    children: [],
    size: 0,
  });

  export function grow<L extends Line, P extends Post>(
    lines: L[],
    post: (line: L) => P,
    sort: (parent: L) => (a: L, b: L) => number,
  ): (line: L) => Node<P> {
    const kids = Map.groupBy(
      lines.filter((line) => line.parent !== null),
      (line) => line.parent!,
    );
    const seen = new Set<Store.Id>();
    const node = (line: L): Node<P> => {
      seen.add(line.id);
      const children = (kids.get(line.id) ?? [])
        .filter((kid) => !seen.has(kid.id))
        .toSorted(sort(line))
        .map(node);
      return {
        post: post(line),
        children,
        size: children.reduce((n, child) => n + 1 + child.size, 0),
      };
    };
    return node;
  }

  export function lineage<L extends Line, P extends Post>(
    lines: Map<Store.Id, L>,
    line: L,
    post: (line: L) => P,
    seen: Set<Store.Id> = new Set([line.id]),
  ): P[] {
    const parent = line.parent === null ? undefined : lines.get(line.parent);
    if (parent === undefined || seen.has(parent.id)) return [];
    seen.add(parent.id);
    return [...lineage(lines, parent, post, seen), post(parent)];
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
    const node = grow(lines, strip, () => compare);
    return {
      thread: id,
      head: dated(head, lines),
      path: [],
      focus: null,
      replies: lines
        .filter((line) => line.parent === null || !held.has(line.parent))
        .toSorted(compare)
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
        strip,
      ),
      focus: strip(focus),
      replies: chat
        ? sorted.slice(here + 1).map(leaf)
        : grow(lines, strip, () => compare)(focus).children,
      flat: chat,
    };
  }

  export const load = (at: Store.Scope, to: At): Tree =>
    "thread" in to ? whole(at, to.thread) : around(at, to.message);

  function flatten<P extends Post>(
    nodes: Node<P>[],
    depth: number,
    max: number,
  ): Row<P>[] {
    return nodes.flatMap((node) => {
      const folded = max > 0 && depth >= max ? node.size : 0;
      const row = { post: node.post, depth, replies: node.size, folded };
      return folded > 0 || node.children.length === 0
        ? [row]
        : [row, ...flatten(node.children, depth + 1, max)];
    });
  }

  export function page<P extends Post>(nodes: Node<P>[], o: Options): Page<P> {
    const stream = flatten(nodes, 1, o.depth);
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
      replies: nodes.reduce((n, node) => n + 1 + node.size, 0),
      rows,
      offset,
      total: stream.length,
      next: offset + rows.length < stream.length ? rows.at(-1)!.post.id : null,
    };
  }

  export const window = (tree: Tree, o: Options): Window => ({
    thread: tree.thread,
    head: tree.head,
    path: tree.path,
    focus: tree.focus,
    ...page(tree.replies, o),
    flat: tree.flat,
  });
}
