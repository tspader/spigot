import { Fail } from "../fail";
import type { Store } from "../store";
import { Thread as Core } from "../thread";

export namespace Thread {
  export type Item = Core.Post & {
    type: string | null;
    title: string | null;
    link: string | null;
    score: number | null;
    descendants: number | null;
    dead: number;
    deleted: number;
  };

  export type Node = Core.Node<Item>;

  export type Row = Core.Row<Item>;

  export type Tree = { story: Item | null; path: Item[]; focus: Node };

  export type Options = Core.Options & { dead: boolean };

  export const defaults: Options = { ...Core.defaults, dead: false };

  export type Window = Core.Page<Item> & {
    story: Item | null;
    path: Item[];
    focus: Item;
    dead: number;
  };

  type Line = Item & { thread: Store.Id | null; kids: string | null };

  type Key = { source: number; id: Store.Id };

  const facts = `i.type, i.score, i.descendants, i.kids,
    coalesce(i.dead, 0) as dead, coalesce(i.deleted, 0) as deleted`;

  const said = `m.id, m.thread, m.parent, m.author as by, m.time, null as title, m.text, null as link, ${facts}`;

  const lead = (at: Store.Scope, id: Store.Id) =>
    at.db
      .query<Line, Key>(
        `select t.id, null as thread, null as parent, t.author as by, t.time, t.title, t.text, t.link, ${facts}
         from threads t left join hn.items i on i.id = t.id
         where t.source = $source and t.id = $id`,
      )
      .get({ source: at.source, id });

  const one = (at: Store.Scope, id: Store.Id) =>
    at.db
      .query<Line, Key>(
        `select ${said} from messages m left join hn.items i on i.id = m.id
         where m.source = $source and m.id = $id`,
      )
      .get({ source: at.source, id });

  const family = (at: Store.Scope, id: Store.Id) =>
    at.db
      .query<Line, Key>(
        `select ${said} from messages m left join hn.items i on i.id = m.id
         where m.source = $source and m.thread = $id`,
      )
      .all({ source: at.source, id });

  const subtree = (at: Store.Scope, id: Store.Id) =>
    at.db
      .query<Line, Key>(
        `with recursive down(id) as (
           select $id
           union select m.id from down cross join messages m on m.source = $source and m.parent = down.id
         )
         select ${said}
         from down cross join messages m on m.source = $source and m.id = down.id
         left join hn.items i on i.id = m.id`,
      )
      .all({ source: at.source, id });

  // The index keeps what an item said before it was deleted; HN shows none of it.
  const item = ({ thread: _, kids: __, ...rest }: Line): Item =>
    rest.deleted === 1
      ? { ...rest, by: null, title: null, text: null, link: null }
      : rest;

  // HN ranks a parent's replies in its kids; the rest follow by time.
  function ranked(parent: Line): (a: Line, b: Line) => number {
    const kids =
      parent.kids === null ? [] : (JSON.parse(parent.kids) as Store.Id[]);
    const rank = new Map(kids.map((kid, i) => [kid, i]));
    const at = (line: Line) => rank.get(line.id) ?? Infinity;
    return (a, b) => at(a) - at(b) || Core.compare(a, b);
  }

  export function load(at: Store.Scope, id: Store.Id): Tree {
    const head = lead(at, id);
    const focus = head ?? one(at, id);
    Fail.must(focus !== null, "not-found", { what: "thread", id });
    const thread = head === null ? focus.thread : head.id;
    const lines = thread === null ? subtree(at, id) : family(at, thread);
    const story = head ?? (thread === null ? null : lead(at, thread));
    return {
      story: story === null ? null : item(story),
      path: Core.lineage(
        new Map(lines.map((line) => [line.id, line])),
        focus,
        item,
      ),
      focus: Core.grow(lines, item, ranked)(focus),
    };
  }

  // A dead reply goes with everything under it; a deleted one stays only to
  // hold up replies still shown.
  function prune(node: Node, o: Options, dead: { n: number }): Node | null {
    if (node.post.dead === 1 && !o.dead) {
      dead.n += 1 + node.size;
      return null;
    }
    const children = node.children.flatMap(
      (child) => prune(child, o, dead) ?? [],
    );
    if (node.post.deleted === 1 && children.length === 0) return null;
    return {
      post: node.post,
      children,
      size: children.reduce((n, child) => n + 1 + child.size, 0),
    };
  }

  export function window(tree: Tree, o: Options): Window {
    const dead = { n: 0 };
    const kept = tree.focus.children.flatMap(
      (child) => prune(child, o, dead) ?? [],
    );
    return {
      story: tree.story,
      path: tree.path,
      focus: tree.focus.post,
      ...Core.page(kept, o),
      dead: dead.n,
    };
  }
}
