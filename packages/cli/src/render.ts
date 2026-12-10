import {
  defaultTheme as t,
  formatTable,
  plainTheme,
  rgb,
  type TableOptions,
} from "@spader/zargs";
import type { Provider } from "@spigot/core/provider";
import type { Run } from "@spigot/core/run";
import type { Search } from "@spigot/core/search";
import type { Snippet } from "@spigot/core/snippet";
import type { Store } from "@spigot/core/store";
import { Thread } from "@spigot/core/thread";

export namespace Render {
  export type Link = (source: string, at: Provider.Link) => string | null;

  export type View = {
    cap: number;
    depth: number;
    limit: number;
    hidden: boolean;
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

  // What its source says of a row: its score, and whether the source hides
  // it or has deleted it.
  type Said = { score?: number | null; hidden: number; deleted: number };

  const points = (s: Said): string[] =>
    s.score === null || s.score === undefined
      ? []
      : [count(s.score, "point", "points")];

  const marks = (s: Said): string[] => [
    ...(s.hidden === 1 ? ["[hidden]"] : []),
    ...(s.deleted === 1 ? ["[deleted]"] : []),
  ];

  const by = (post: Thread.Post) =>
    post.deleted === 1 ? "[deleted]" : (post.by ?? "[unknown]");

  function facts(post: Thread.Post, replies: number): string[] {
    return [
      by(post),
      when(post.time),
      ...(replies > 0 ? [count(replies, "reply", "replies")] : []),
      ...(post.hidden === 1 ? ["[hidden]"] : []),
    ];
  }

  function opening(source: string, w: Thread.Window, o: View): string[] {
    const h = w.head;
    const id = h?.id ?? w.thread!;
    const meta = [
      ref(source, id),
      ...(h === null
        ? ["[thread not held]"]
        : [...some(h.container), ...some(h.by), when(h.time), ...points(h)]),
      count(w.replies, "message", "messages"),
      ...(h === null ? [] : marks(h)),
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
    const hidden =
      w.hidden > 0
        ? [`${w.hidden.toLocaleString("en-US")} hidden (--hidden)`]
        : [];
    return [shown, ...depth, ...hidden].join(" · ");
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
      ...(o.hidden ? ["--hidden"] : []),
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

  // What stdout can show. Colors and hyperlinks are for a terminal, and so is
  // wrapping to its width; piped output, which agents read, stays plain.
  export type Term = { color: boolean; links: boolean; width: number | null };

  export const plain: Term = { color: false, links: false, width: null };

  export const term = (
    out: { isTTY?: boolean; columns?: number },
    color: boolean,
  ): Term =>
    out.isTTY === true
      ? { color, links: true, width: out.columns ?? 80 }
      : plain;

  type Paint = (text: string) => string;

  const bare: Paint = (text) => text;

  // A provider kind gets its hue from its name, out of the ones spn paints
  // names with, at the same saturation and value.
  const hues = [30, 40, 50, 60, 160, 180, 200, 220, 240, 250, 280, 310, 340];

  // FNV-1a, so a name keeps its hue from run to run.
  const hash = (text: string): number =>
    [...new TextEncoder().encode(text)].reduce(
      (h, byte) => Math.imul(h ^ byte, 0x01000193) >>> 0,
      0x811c9dc5,
    );

  function hsv(h: number, s: number, v: number): [number, number, number] {
    const at = (n: number) => {
      const k = (n + h / 60) % 6;
      return Math.trunc((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255);
    };
    return [at(5), at(3), at(1)];
  }

  export const kind = (term: Term, name: string): Paint =>
    term.color ? rgb(...hsv(hues[hash(name) % hues.length]!, 0.4, 0.75)) : bare;

  // A table under a dim heading, no wider than the terminal.
  export const table = (
    term: Term,
    headers: string[],
    columns: string[][],
    o: Pick<TableOptions, "format" | "truncate"> = {},
  ): string =>
    formatTable(headers, columns, {
      ...o,
      maxWidth: term.width ?? Infinity,
      theme: term.color ? t : plainTheme,
    }).join("\n");

  // How long, in its largest whole unit.
  export function span(ms: number): string {
    const s = Math.max(0, Math.floor(ms / 1000));
    const units: [number, string][] = [
      [86_400, "d"],
      [3_600, "h"],
      [60, "m"],
    ];
    const [size, unit] = units.find(([n]) => s >= n) ?? [1, "s"];
    return `${Math.floor(s / size)}${unit}`;
  }

  export const ago = (now: number, ms: number | null): string =>
    ms === null ? "never" : `${span(now - ms)} ago`;

  // A stretch of a line and how it is painted. Only prose (titles, snippets)
  // wraps between its words; a fact like a date or a count stays whole.
  type Seg = { text: string; paint: Paint; prose: boolean };

  const seg = (text: string, paint: Paint = bare): Seg => ({
    text,
    paint,
    prose: false,
  });

  const prose = (text: string, paint: Paint = bare): Seg => ({
    text,
    paint,
    prose: true,
  });

  type Ink = {
    term: Term;
    dim: Paint;
    hit: Paint;
    place: Paint;
    who: Paint;
    link: (url: string | null) => Paint;
  };

  // Control characters would reach the terminal as commands.
  const clean = (text: string): string =>
    text.replace(/\t/g, " ").replace(/[\x00-\x1f\x7f]/g, "");

  const osc =
    (url: string): Paint =>
    (text) =>
      `\x1b]8;;${clean(url)}\x1b\\${text}\x1b]8;;\x1b\\`;

  function ink(term: Term): Ink {
    const on = (paint: Paint): Paint => (term.color ? paint : bare);
    return {
      term,
      dim: on(t.dim),
      hit: on(t.primary),
      place: on(t.link),
      who: on(t.arg),
      link: (url) => (term.links && url !== null ? osc(url) : bare),
    };
  }

  const both =
    (outer: Paint, inner: Paint): Paint =>
    (text) =>
      outer(inner(text));

  // A word is the pieces between two runs of spaces, so its paint can change
  // midway, as it does where a hit is part of a word.
  type Word = { gap: Seg[]; word: Seg[] };

  function parts(s: Seg): string[] {
    const text = clean(s.text);
    return s.prose || text.trim() === "" ? text.split(/( +)/) : [text];
  }

  function words(segs: Seg[]): Word[] {
    const out: Word[] = [];
    const state: Word = { gap: [], word: [] };
    for (const s of segs)
      for (const part of parts(s)) {
        if (part === "") continue;
        const space = part.startsWith(" ");
        if (space && state.word.length > 0) {
          out.push({ gap: state.gap, word: state.word });
          state.gap = [];
          state.word = [];
        }
        (space ? state.gap : state.word).push({ ...s, text: part });
      }
    if (state.word.length > 0) out.push({ gap: state.gap, word: state.word });
    return out;
  }

  const wide = (segs: Seg[]): number =>
    segs.reduce((n, s) => n + Bun.stringWidth(s.text), 0);

  // Fills rows up to their room, breaking only at spaces, which the break
  // drops; a word wider than a row gets a row to itself.
  function fill(list: Word[], first: number, rest: number): Seg[][] {
    const rows: Seg[][] = [[]];
    const state = { room: first };
    for (const [i, { gap, word }] of list.entries()) {
      const need = wide(word);
      if (i === 0) {
        rows[0]!.push(...word);
        state.room -= need;
      } else if (wide(gap) + need <= state.room) {
        rows.at(-1)!.push(...gap, ...word);
        state.room -= wide(gap) + need;
      } else {
        rows.push([...word]);
        state.room = rest - need;
      }
    }
    return rows;
  }

  // Neighbours painted alike are painted as one, so a link spans the spaces
  // between its words.
  function draw(row: Seg[]): string {
    const runs: Seg[] = [];
    for (const s of row) {
      const last = runs.at(-1);
      if (last?.paint === s.paint)
        runs[runs.length - 1] = { ...last, text: last.text + s.text };
      else runs.push(s);
    }
    return runs.map((r) => r.paint(r.text)).join("");
  }

  // A line at an indent. On a terminal it wraps at spaces to the width, each
  // continuation at hang; elsewhere it stays one line.
  function lay(o: Term, indent: number, segs: Seg[], hang = indent): string {
    const width = o.width ?? Infinity;
    return fill(words(segs), width - indent, width - hang)
      .map((row, i) => " ".repeat(i === 0 ? indent : hang) + draw(row))
      .join("\n");
  }

  const fields = (segs: Seg[]): Seg[] =>
    segs.flatMap((s, i) => (i === 0 ? [s] : [seg("  "), s]));

  // Results sit two blank lines apart, the first one under its summary.
  const spaced = (results: string[][]): string[] =>
    results.flatMap((r, i) => [...(i === 0 ? [""] : ["", ""]), ...r]);

  // A snippet, wrapped as a block under the line it belongs to.
  function quote(line: Snippet.Line, indent: number, ink: Ink): string[] {
    if (line.spans.length === 0) return [];
    return [
      lay(ink.term, indent, [
        ...(line.head ? [seg("…", ink.dim)] : []),
        ...line.spans.map((s) => prose(s.text, s.hit ? ink.hit : bare)),
        ...(line.tail ? [seg("…", ink.dim)] : []),
      ]),
    ];
  }

  // A hit under its thread: its bar and facts, then its snippet.
  function hit(facts: Seg[], snippet: Snippet.Line, ink: Ink): string[] {
    return [
      lay(ink.term, 2, [seg("▌", ink.dim), seg(" "), ...fields(facts)], 6),
      ...quote(snippet, 4, ink),
    ];
  }

  const day = (ms: number | null): string =>
    ms === null ? "unknown date" : when(ms).slice(0, 10);

  const filters = (o: Search.Filter) => [
    ...(o.since === undefined ? [] : [`since ${day(o.since)}`]),
    ...(o.until === undefined ? [] : [`until ${day(o.until)}`]),
    ...(o.sources === undefined ? [] : [`in ${o.sources.join(", ")}`]),
    ...(o.bots ? ["bots included"] : []),
    ...(o.hidden ? ["hidden and deleted included"] : []),
  ];

  // On a terminal a thread's title leads to its page.
  function headline(h: Search.Head, link: Link, ink: Ink): string {
    return lay(
      ink.term,
      0,
      fields([
        seg(day(h.time), ink.dim),
        ...some(h.container).map((c) => seg(c, ink.place)),
        prose(
          h.title ?? "[untitled]",
          ink.link(link(h.source, { thread: h.id }) ?? h.link),
        ),
        ...points(h).map((p) => seg(p, ink.dim)),
        seg(count(h.replies, "message", "messages"), ink.dim),
        ...marks(h).map((m) => seg(m, ink.dim)),
        seg(ref(h.source, h.id), ink.dim),
      ]),
      4,
    );
  }

  // A link the thread carries, like a story's url, is always shown; its page
  // only off a terminal, where the title cannot lead there.
  function pages(h: Search.Head, link: Link, ink: Ink): string[] {
    return [
      ...some(h.link).map((l) => `  ${ink.place(l)}`),
      ...(ink.term.links
        ? []
        : some(link(h.source, { thread: h.id })).map((l) => `  ${l}`)),
    ];
  }

  const sorts = {
    rank: "best match first",
    new: "newest first",
  };

  // The top threads go by their score where their source keeps one and by
  // their messages where it does not, so the order is named for what is shown.
  function top(rows: Search.Head[]): string {
    const scored = rows.filter((h) => h.score !== null).length;
    if (scored === 0) return "most messages first";
    return scored === rows.length
      ? "most points first"
      : "most points or messages first";
  }

  function threads(
    r: Search.Threads,
    o: Search.ThreadOptions,
    link: Link,
    ink: Ink,
  ): string[] {
    const summary = [
      r.total === 0
        ? "no threads match"
        : `${count(r.total, "thread", "threads")} · showing ${r.rows.length}`,
      o.sort === "top" ? top(r.rows) : sorts[o.sort],
      ...filters(o),
      ...(o.min === undefined ? [] : [`≥ ${count(o.min, "point", "points")}`]),
    ].join(" · ");
    return [
      ink.dim(summary),
      ...spaced(
        r.rows.map((h) => [
          headline(h, link, ink),
          ...pages(h, link, ink),
          ...(h.snippet === null ? [] : quote(h.snippet, 2, ink)),
        ]),
      ),
    ];
  }

  const orders = {
    top: "most replies first",
    rank: "best match first",
    new: "newest first",
  };

  function more(g: Search.Group, o: Search.MessageOptions, ink: Ink): string[] {
    const rest = g.total - g.hits.length;
    if (rest <= 0) return [];
    if (o.in !== undefined || g.thread === null)
      return [`  ${ink.dim(`[+${rest} more: raise -n]`)}`];
    const args = [
      "spigot search",
      shell(o.query),
      "--thread",
      ref(g.source, g.thread),
      ...(o.since === undefined ? [] : ["-s", day(o.since)]),
      ...(o.until === undefined ? [] : ["-u", day(o.until)]),
      ...(o.sort === "top" ? [] : ["--sort", o.sort]),
      ...(o.bots ? ["--bots"] : []),
      ...(o.hidden ? ["--hidden"] : []),
    ];
    return [`  ${ink.dim(`[+${rest} more: ${args.join(" ")}]`)}`];
  }

  function group(
    g: Search.Group,
    o: Search.MessageOptions,
    link: Link,
    ink: Ink,
  ): string[] {
    const head =
      g.head !== null
        ? [headline(g.head, link, ink)]
        : [
            lay(
              ink.term,
              0,
              fields([
                seg(
                  g.thread === null ? "[in no thread]" : "[thread not held]",
                  ink.dim,
                ),
                seg(
                  g.thread === null ? g.source : ref(g.source, g.thread),
                  ink.dim,
                ),
              ]),
            ),
          ];
    const hits = g.hits.flatMap((h) => {
      const page =
        g.thread === null
          ? null
          : link(g.source, { thread: g.thread, message: h.id });
      const facts = [
        seg(day(h.time), ink.dim),
        seg(h.by ?? "[unknown]", ink.who),
        ...(h.replies > 0
          ? [seg(count(h.replies, "reply", "replies"), ink.dim)]
          : []),
        ...marks(h).map((m) => seg(m, ink.dim)),
        seg(ref(g.source, h.id), both(ink.link(page), ink.dim)),
      ];
      const [top, ...rest] = hit(facts, h.snippet, ink);
      return [
        top!,
        ...(ink.term.links ? [] : some(page).map((l) => `    ${l}`)),
        ...rest,
      ];
    });
    return [...head, ...hits, ...more(g, o, ink)];
  }

  function messages(
    r: Search.Messages,
    o: Search.MessageOptions,
    link: Link,
    ink: Ink,
  ): string[] {
    const shown = r.groups.reduce((n, g) => n + g.hits.length, 0);
    const summary = [
      r.total === 0
        ? "no messages match"
        : `${count(r.total, "message", "messages")} in ${count(r.threads, "thread", "threads")} · showing ${shown} in ${count(r.groups.length, "thread", "threads")}`,
      orders[o.sort],
      ...filters(o),
    ].join(" · ");
    return [
      ink.dim(summary),
      ...spaced(r.groups.map((g) => group(g, o, link, ink))),
    ];
  }

  export type Found = {
    threads: Search.Threads | null;
    messages: Search.Messages | null;
  };

  const reads = {
    thread: "spigot thread <ref> reads a thread and its messages",
    message:
      "spigot message <ref> reads a message with its thread, parents, and replies",
  };

  export function search(
    r: Found,
    o: Search.MessageOptions & Pick<Search.ThreadOptions, "min">,
    link: Link,
    term: Term,
  ): string {
    const i = ink(term);
    const hits = r.messages?.groups.reduce((n, g) => n + g.hits.length, 0);
    const sections = [
      ...(r.threads === null ? [] : [threads(r.threads, o, link, i)]),
      ...(r.messages === null ? [] : [messages(r.messages, o, link, i)]),
    ];
    const hints = [
      ...((r.threads?.rows.length ?? 0) > 0 ? [reads.thread] : []),
      ...((hits ?? 0) > 0 ? [reads.message] : []),
    ];
    return [
      ...sections.flatMap((s, n) => (n === 0 ? s : ["", "", ...s])),
      ...(hints.length === 0 ? [] : ["", ...hints.map(i.dim)]),
    ].join("\n");
  }

  export const synced = (source: string, s: Run.Summary): string =>
    [
      `${source}: ${count(s.threads, "new thread", "new threads")}`,
      count(s.messages, "new message", "new messages"),
      s.end === "done" ? "caught up" : "stopped early",
    ].join(" · ");
}
