import type { Search as HnSearch } from "@spigot/core/hn/search";
import { Thread as HnThread } from "@spigot/core/hn/thread";
import type { Provider } from "@spigot/core/provider";
import type { Run } from "@spigot/core/run";
import type { Search } from "@spigot/core/search";
import type { Store } from "@spigot/core/store";
import { Thread } from "@spigot/core/thread";

export namespace Render {
  export type Link = (source: string, at: Provider.Link) => string | null;

  export type View = {
    cap: number;
    depth: number;
    limit: number;
    link: (at: Provider.Link) => string | null;
  };

  export const defaults = { cap: 1000 };

  export const when = (ms: number | null): string =>
    ms === null
      ? "unknown time"
      : new Date(ms).toISOString().slice(0, 16).replace("T", " ");

  export const cap = (text: string, n: number): string =>
    n > 0 && text.length > n
      ? `${text.slice(0, n)}… [+${text.length - n} chars]`
      : text;

  export const shell = (text: string): string =>
    /^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`;

  export const ref = (source: string, id: Store.Id): string =>
    shell(`${source}:${id}`);

  const count = (n: number, one: string, many: string) =>
    `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

  const line = (text: string, n: number): string => {
    const one = text.replace(/\s+/g, " ").trim();
    return one.length > n ? `${one.slice(0, n - 1)}…` : one;
  };

  const pad = (depth: number) => "  ".repeat(Math.max(0, depth - 1));

  const indent = (text: string, depth: number) =>
    text
      .split("\n")
      .map((l) => (l === "" ? "" : `${pad(depth)}${l}`))
      .join("\n");

  const some = <T>(value: T | null | undefined): T[] =>
    value === null || value === undefined ? [] : [value];

  const by = (post: Thread.Post) => post.by ?? "[unknown]";

  function facts(post: Thread.Post, replies: number): string[] {
    return [
      by(post),
      when(post.time),
      ...(replies > 0 ? [count(replies, "reply", "replies")] : []),
    ];
  }

  function opening(source: string, w: Thread.Window, o: View): string[] {
    const h = w.head;
    const id = h?.id ?? w.thread!;
    const meta = [
      ref(source, id),
      ...(h === null
        ? ["[thread not held]"]
        : [...some(h.container), ...some(h.by), when(h.time)]),
      count(w.replies, "message", "messages"),
    ];
    const top = [
      ...some(h?.title),
      ...some(h?.link),
      ...some(o.link({ thread: id })),
    ];
    const text = h?.text ?? null;
    return [
      meta.join("  "),
      ...top,
      ...(text === null
        ? []
        : [...(top.length > 0 ? [""] : []), cap(text, o.cap)]),
    ];
  }

  function focused(
    source: string,
    w: Thread.Window,
    focus: Thread.Post,
    o: View,
  ): string[] {
    const thread =
      w.thread === null
        ? []
        : [
            [
              ref(source, w.thread),
              w.head === null
                ? "[thread not held]"
                : (w.head.title ?? "[untitled]"),
            ].join("  "),
          ];
    const path = w.path.map(
      (p) => `↳ ${p.id}  ${by(p)}: ${line(p.text ?? "", 100)}`,
    );
    const web =
      w.thread === null
        ? null
        : o.link({ thread: w.thread, message: focus.id });
    return [
      ...thread,
      ...path,
      [ref(source, focus.id), ...facts(focus, w.flat ? 0 : w.replies)].join(
        "  ",
      ),
      ...some(web),
      ...some(focus.text).map((text) => cap(text, o.cap)),
    ];
  }

  function nouns(w: Thread.Window): [string, string] {
    if (!w.flat) return ["reply", "replies"];
    return w.focus === null
      ? ["message", "messages"]
      : ["later message", "later messages"];
  }

  function summary(w: Thread.Window, o: View): string {
    const [one, many] = nouns(w);
    const depth = o.depth > 0 && !w.flat ? [`depth ≤ ${o.depth}`] : [];
    const shown =
      w.total === 0
        ? `no ${many}`
        : w.rows.length === 0
          ? `none left of ${count(w.total, one, many)}`
          : `showing ${w.offset + 1}–${w.offset + w.rows.length} of ${count(w.total, one, many)}`;
    return [shown, ...depth].join(" · ");
  }

  // A reply whose parent is not held hangs at the top, so it says what it answers.
  function stray(w: Thread.Window, r: Thread.Row): string[] {
    const parent = r.post.parent;
    return r.depth === 1 &&
      parent !== null &&
      parent !== w.thread &&
      parent !== w.focus?.id
      ? [`reply to ${parent}, not held`]
      : [];
  }

  function row(
    source: string,
    w: Thread.Window,
    r: Thread.Row,
    o: View,
  ): string[] {
    const text =
      r.post.text === null ? [] : [indent(cap(r.post.text, o.cap), r.depth)];
    const fold =
      r.folded > 0
        ? [
            `${pad(r.depth + 1)}[${count(r.folded, "reply", "replies")}: spigot message ${ref(source, r.post.id)}]`,
          ]
        : [];
    return [
      "",
      `${pad(r.depth)}▌ ${[r.post.id, ...facts(r.post, r.replies), ...stray(w, r)].join("  ")}`,
      ...text,
      ...fold,
    ];
  }

  function next(source: string, w: Thread.Window, o: View): string[] {
    if (w.next === null) return [];
    const rest = w.total - w.offset - w.rows.length;
    const args = [
      "spigot",
      w.focus === null ? "thread" : "message",
      ref(source, w.focus?.id ?? w.thread!),
      "--after",
      shell(String(w.next)),
      ...(o.limit === Thread.defaults.limit ? [] : ["-n", String(o.limit)]),
      ...(o.depth === Thread.defaults.depth
        ? []
        : ["--depth", String(o.depth)]),
      ...(o.cap === defaults.cap ? [] : ["--cap", String(o.cap)]),
    ];
    return ["", `… ${rest} more: ${args.join(" ")}`];
  }

  export function thread(source: string, w: Thread.Window, o: View): string {
    return [
      ...(w.focus === null
        ? opening(source, w, o)
        : focused(source, w, w.focus, o)),
      "",
      summary(w, o),
      ...w.rows.flatMap((r) => row(source, w, r, o)),
      ...next(source, w, o),
    ].join("\n");
  }

  const day = (ms: number | null): string =>
    ms === null ? "unknown date" : when(ms).slice(0, 10);

  const flat = (text: string): string => text.replace(/\s+/g, " ").trim();

  const filters = (o: Search.Filter) => [
    ...(o.since === undefined ? [] : [`since ${day(o.since)}`]),
    ...(o.sources === undefined ? [] : [`in ${o.sources.join(", ")}`]),
    ...(o.bots ? ["bots included"] : []),
  ];

  function headline(h: Search.Head): string {
    return [
      ref(h.source, h.id),
      ...some(h.container),
      day(h.time),
      count(h.replies, "message", "messages"),
      h.title ?? "[untitled]",
    ].join("  ");
  }

  const sorts = {
    top: "most messages first",
    new: "newest first",
  };

  export function threads(
    r: Search.Threads,
    o: Search.ThreadOptions,
    link: Link,
  ): string {
    const summary = [
      r.total === 0
        ? "no threads match"
        : `${count(r.total, "thread", "threads")} · showing ${r.rows.length}`,
      sorts[o.sort],
      ...filters(o),
    ].join(" · ");
    const rows = r.rows.flatMap((h) => [
      headline(h),
      ...some(h.link).map((l) => `  ${l}`),
      ...some(link(h.source, { thread: h.id })).map((l) => `  ${l}`),
      ...some(h.snippet).map((s) => `  ${flat(s)}`),
    ]);
    const hint =
      r.rows.length === 0
        ? []
        : ["", "spigot thread <ref> reads a thread and its messages"];
    return [summary, "", ...rows, ...hint].join("\n");
  }

  const orders = {
    top: "most replies first",
    rank: "best match first",
    new: "newest first",
  };

  function more(g: Search.Group, o: Search.MessageOptions): string[] {
    const rest = g.total - g.hits.length;
    if (rest <= 0) return [];
    if (o.in !== undefined || g.thread === null)
      return [`  [+${rest} more: raise -n]`];
    const args = [
      "spigot messages",
      shell(o.query),
      "--thread",
      ref(g.source, g.thread),
      ...(o.since === undefined ? [] : ["-s", day(o.since)]),
      ...(o.sort === "top" ? [] : ["--sort", o.sort]),
      ...(o.bots ? ["--bots"] : []),
    ];
    return [`  [+${rest} more: ${args.join(" ")}]`];
  }

  function group(
    g: Search.Group,
    o: Search.MessageOptions,
    link: Link,
  ): string[] {
    const head =
      g.head !== null
        ? headline(g.head)
        : g.thread === null
          ? `${g.source}  [in no thread]`
          : `${ref(g.source, g.thread)}  [thread not held]`;
    const hits = g.hits.flatMap((h) => [
      `  ▌ ${[
        ref(g.source, h.id),
        h.by ?? "[unknown]",
        day(h.time),
        ...(h.replies > 0 ? [count(h.replies, "reply", "replies")] : []),
      ].join("  ")}`,
      ...some(
        g.thread === null
          ? null
          : link(g.source, { thread: g.thread, message: h.id }),
      ).map((l) => `    ${l}`),
      `    ${flat(h.snippet)}`,
    ]);
    return ["", head, ...hits, ...more(g, o)];
  }

  export function messages(
    r: Search.Messages,
    o: Search.MessageOptions,
    link: Link,
  ): string {
    const shown = r.groups.reduce((n, g) => n + g.hits.length, 0);
    const summary = [
      r.total === 0
        ? "no messages match"
        : `${count(r.total, "message", "messages")} in ${count(r.threads, "thread", "threads")} · showing ${shown} in ${count(r.groups.length, "thread", "threads")}`,
      orders[o.sort],
      ...filters(o),
    ].join(" · ");
    const hint =
      shown === 0
        ? []
        : [
            "",
            "spigot message <ref> reads a message with its thread, parents, and replies",
          ];
    return [
      summary,
      ...r.groups.flatMap((g) => group(g, o, link)),
      ...hint,
    ].join("\n");
  }

  type Picked = { source?: string };

  const hn = (o: Picked, ...args: string[]): string =>
    [
      "spigot hn",
      ...args,
      ...(o.source === undefined ? [] : ["--source", shell(o.source)]),
    ].join(" ");

  const since = (ms?: number) => (ms === undefined ? [] : [`since ${day(ms)}`]);

  function story(s: HnSearch.Story): string {
    return [
      s.id,
      ...(s.type === "story" ? [] : [s.type ?? "[untyped]"]),
      day(s.time),
      count(s.score ?? 0, "point", "points"),
      ...(s.descendants === null
        ? []
        : [count(s.descendants, "comment", "comments")]),
      ...(s.dead === 1 ? ["[dead]"] : []),
      ...(s.deleted === 1 ? ["[deleted]"] : []),
      s.title ?? "[untitled]",
    ].join("  ");
  }

  const points = {
    top: "most points first",
    new: "newest first",
  };

  export function stories(
    r: HnSearch.Stories,
    o: HnSearch.StoryOptions & Picked,
  ): string {
    const summary = [
      r.total === 0
        ? "no stories match"
        : `${count(r.total, "story", "stories")} · showing ${r.rows.length}`,
      points[o.sort],
      ...since(o.since),
      ...(o.min > 0 ? [`≥ ${count(o.min, "point", "points")}`] : []),
      ...(o.dead ? ["dead and deleted included"] : []),
    ].join(" · ");
    const rows = r.rows.flatMap((s) => [
      story(s),
      ...some(s.link).map((l) => `  ${l}`),
      ...some(s.snippet).map((x) => `  ${flat(x)}`),
    ]);
    const hint =
      r.rows.length === 0
        ? []
        : ["", `${hn(o, "thread <id>")} reads a story and its comments`];
    return [summary, "", ...rows, ...hint].join("\n");
  }

  function rest(
    g: HnSearch.Group,
    o: HnSearch.CommentOptions & Picked,
  ): string[] {
    const left = g.total - g.hits.length;
    if (left <= 0) return [];
    if (o.in !== undefined || g.thread === null)
      return [`  [+${left} more: raise -n]`];
    const args = [
      "comments",
      shell(o.query),
      "--in",
      shell(String(g.thread)),
      ...(o.since === undefined ? [] : ["-s", day(o.since)]),
      ...(o.sort === "top" ? [] : ["--sort", o.sort]),
    ];
    return [`  [+${left} more: ${hn(o, ...args)}]`];
  }

  function discussion(
    g: HnSearch.Group,
    o: HnSearch.CommentOptions & Picked,
  ): string[] {
    const head =
      g.story !== null
        ? story(g.story)
        : `${g.thread ?? "?"}  [story not in the database]`;
    const hits = g.hits.flatMap((h) => [
      `  ▌ ${[
        h.id,
        h.by ?? "[unknown]",
        day(h.time),
        ...(h.replies > 0 ? [count(h.replies, "reply", "replies")] : []),
      ].join("  ")}`,
      `    ${flat(h.snippet)}`,
    ]);
    return ["", head, ...hits, ...rest(g, o)];
  }

  export function comments(
    r: HnSearch.Comments,
    o: HnSearch.CommentOptions & Picked,
  ): string {
    const shown = r.groups.reduce((n, g) => n + g.hits.length, 0);
    const summary = [
      r.total === 0
        ? "no comments match"
        : `${count(r.total, "comment", "comments")} in ${count(r.threads, "thread", "threads")} · showing ${shown} in ${count(r.groups.length, "thread", "threads")}`,
      orders[o.sort],
      ...since(o.since),
    ].join(" · ");
    const hint =
      shown === 0
        ? []
        : [
            "",
            `${hn(o, "thread <id>")} reads a comment with its story, parents, and replies`,
          ];
    return [
      summary,
      ...r.groups.flatMap((g) => discussion(g, o)),
      ...hint,
    ].join("\n");
  }

  type Look = Picked & {
    cap: number;
    depth: number;
    limit: number;
    dead: boolean;
  };

  const writer = (item: HnThread.Item) =>
    item.deleted === 1 ? "[deleted]" : (item.by ?? "[unknown]");

  function said(item: HnThread.Item, replies: number): string[] {
    const counted =
      item.descendants !== null
        ? [count(item.descendants, "comment", "comments")]
        : replies > 0
          ? [count(replies, "reply", "replies")]
          : [];
    return [
      writer(item),
      when(item.time),
      ...(item.score === null ? [] : [count(item.score, "point", "points")]),
      ...counted,
      ...(item.dead === 1 ? ["[dead]"] : []),
    ];
  }

  function body(item: HnThread.Item, o: Look): string[] {
    return [
      ...some(item.title),
      ...some(item.link),
      ...(item.text === null
        ? []
        : [...(item.title === null ? [] : [""]), cap(item.text, o.cap)]),
    ];
  }

  function heading(w: HnThread.Window, o: Look): string[] {
    const s = w.story;
    const story =
      s === null || s.id === w.focus.id
        ? []
        : [[s.id, ...some(s.type), s.title ?? "[untitled]"].join("  ")];
    const path = w.path.map(
      (p) => `↳ ${p.id}  ${writer(p)}: ${line(p.text ?? "", 100)}`,
    );
    return [
      ...story,
      ...path,
      [w.focus.id, ...some(w.focus.type), ...said(w.focus, w.replies)].join(
        "  ",
      ),
      ...body(w.focus, o),
    ];
  }

  function tally(w: HnThread.Window, o: Look): string {
    const depth = o.depth > 0 ? [`depth ≤ ${o.depth}`] : [];
    const hidden =
      w.dead > 0
        ? [`${count(w.dead, "dead reply", "dead replies")} hidden (--dead)`]
        : [];
    const shown =
      w.total === 0
        ? "no replies"
        : w.rows.length === 0
          ? `none left of ${count(w.total, "reply", "replies")}`
          : `showing ${w.offset + 1}–${w.offset + w.rows.length} of ${count(w.total, "reply", "replies")}`;
    return [shown, ...depth, ...hidden].join(" · ");
  }

  function reply(r: HnThread.Row, o: Look): string[] {
    const text =
      r.post.text === null ? [] : [indent(cap(r.post.text, o.cap), r.depth)];
    const fold =
      r.folded > 0
        ? [
            `${pad(r.depth + 1)}[${count(r.folded, "reply", "replies")}: ${hn(o, "thread", shell(String(r.post.id)))}]`,
          ]
        : [];
    return [
      "",
      `${pad(r.depth)}▌ ${[r.post.id, ...said(r.post, r.replies)].join("  ")}`,
      ...text,
      ...fold,
    ];
  }

  function onward(w: HnThread.Window, o: Look): string[] {
    if (w.next === null) return [];
    const left = w.total - w.offset - w.rows.length;
    const args = [
      "thread",
      shell(String(w.focus.id)),
      "--after",
      shell(String(w.next)),
      ...(o.limit === HnThread.defaults.limit ? [] : ["-n", String(o.limit)]),
      ...(o.depth === HnThread.defaults.depth
        ? []
        : ["--depth", String(o.depth)]),
      ...(o.cap === defaults.cap ? [] : ["--cap", String(o.cap)]),
      ...(o.dead ? ["--dead"] : []),
    ];
    return ["", `… ${left} more: ${hn(o, ...args)}`];
  }

  export function item(w: HnThread.Window, o: Look): string {
    return [
      ...heading(w, o),
      "",
      tally(w, o),
      ...w.rows.flatMap((r) => reply(r, o)),
      ...onward(w, o),
    ].join("\n");
  }

  export const synced = (source: string, s: Run.Summary): string =>
    [
      `${source}: ${count(s.threads, "new thread", "new threads")}`,
      count(s.messages, "new message", "new messages"),
      s.end === "done" ? "caught up" : "stopped early",
    ].join(" · ");
}
