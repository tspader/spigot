export namespace Snippet {
  export type Span = { text: string; hit: boolean };

  // One line of a text, cut around its densest run of hits; head and tail say
  // whether the line goes on past either end.
  export type Line = { spans: Span[]; head: boolean; tail: boolean };

  const open = "\x02";
  const close = "\x03";

  // The whole column with its hits marked, for line() to cut from.
  export const query = (table: string, column: number) =>
    `select highlight(${table}, ${column}, char(2), char(3)) as text
     from ${table} where ${table} match $match and rowid = $key`;

  export const marked = (text: string | null): text is string =>
    text !== null && text.includes(open);

  // Characters kept before the first hit, spanned by one run of hits, and
  // shown in a line at most; urls longer than long are shortened.
  const lead = 48;
  const window = 80;
  const max = 240;
  const long = 64;

  // A long url says little past its host, the parts with hits, and its last
  // part, which is itself cut short unless a hit is in it.
  function url(raw: string): string {
    if (raw.length <= long) return raw;
    const [host = "", ...parts] = raw.replace(/^https?:\/\//, "").split("/");
    const kept = parts.flatMap((part, i) =>
      part.includes(open)
        ? [part]
        : i < parts.length - 1
          ? [null]
          : [part.length > 24 ? `${part.slice(0, 20)}…` : part],
    );
    const runs = kept.filter(
      (part, i) => part !== null || kept[i - 1] !== null,
    );
    return [host, ...runs.map((part) => part ?? "…")].join("/");
  }

  // Markup is noise in a line of plain text: links keep their words, tags and
  // bold markers go, and long urls shrink.
  const tidy = (text: string): string =>
    text
      .replace(/!?\[([^\]\n]*)\]\([^)\s]*\)/g, "$1")
      .replace(/<\/?[a-z][^>\n]*>/gi, " ")
      .replace(/\*\*/g, "")
      .replace(/https?:\/\/[^\s<>()[\]]+/g, url)
      .replace(/[ \t]+/g, " ");

  type Range = { start: number; stop: number };

  type Mark = Range & { term: string };

  function parse(text: string): { plain: string; marks: Mark[] } {
    const state = { plain: "", from: -1 };
    const marks: Mark[] = [];
    for (const part of text.split(/([\x02\x03])/)) {
      if (part === open) state.from = state.plain.length;
      else if (part === close) {
        if (state.from >= 0 && state.from < state.plain.length)
          marks.push({
            start: state.from,
            stop: state.plain.length,
            term: state.plain.slice(state.from).toLowerCase(),
          });
        state.from = -1;
      } else state.plain += part;
    }
    return { plain: state.plain, marks };
  }

  function lines(plain: string): Range[] {
    const state = { offset: 0 };
    return plain.split("\n").map((text) => {
      const body = text.trim();
      const start = state.offset + text.indexOf(body);
      state.offset += text.length + 1;
      return { start, stop: start + body.length };
    });
  }

  function bucket(rows: Range[], marks: Mark[]): Mark[][] {
    const out = rows.map((): Mark[] => []);
    const state = { row: 0 };
    for (const m of marks) {
      while (
        state.row + 1 < rows.length &&
        rows[state.row + 1]!.start <= m.start
      )
        state.row++;
      out[state.row]!.push(m);
    }
    return out;
  }

  const terms = (marks: Mark[]): number =>
    new Set(marks.map((m) => m.term)).size;

  // Where the most distinct terms fall within one window.
  const anchor = (hits: Mark[], start: number): number =>
    hits.reduce(
      (best, m, i) => {
        const score = terms(
          hits.slice(i, i + window).filter((h) => h.start < m.start + window),
        );
        return score > best.score ? { at: m.start, score } : best;
      },
      { at: start, score: 0 },
    ).at;

  // Starts a little before the anchor at the first word in reach, or else at
  // the start of the word reach ends in.
  function clip(plain: string, start: number, at: number): number {
    const from = Math.max(start, at - lead);
    if (from === start || plain[from - 1] === " ") return from;
    const gap = plain.indexOf(" ", from);
    if (gap !== -1 && gap < at) return gap + 1;
    return Math.max(start, plain.lastIndexOf(" ", from) + 1);
  }

  // Ends at the line's end, or at the last word that fits.
  function end(plain: string, start: number, stop: number): number {
    if (stop - start <= max) return stop;
    const gap = plain.lastIndexOf(" ", start + max);
    return gap > start ? gap : start + max;
  }

  function spans(
    plain: string,
    hits: Mark[],
    start: number,
    stop: number,
  ): Span[] {
    const out: Span[] = [];
    const state = { at: start };
    for (const m of hits.filter((h) => h.start < stop && h.stop > start)) {
      const from = Math.max(m.start, start);
      const to = Math.min(m.stop, stop);
      if (from > state.at)
        out.push({ text: plain.slice(state.at, from), hit: false });
      out.push({ text: plain.slice(from, to), hit: true });
      state.at = to;
    }
    if (stop > state.at)
      out.push({ text: plain.slice(state.at, stop), hit: false });
    return out;
  }

  // The line with the most distinct terms, cut around its densest run of
  // them; a text without hits gives its first line.
  export function line(text: string): Line {
    const { plain, marks } = parse(tidy(text));
    const rows = lines(plain);
    const hits = bucket(rows, marks);
    const scores = rows.map((r, i) =>
      r.stop > r.start ? terms(hits[i]!) : -1,
    );
    const best = scores.reduce((b, s, i) => (s > scores[b]! ? i : b), 0);
    const row = rows[best]!;
    const start = clip(plain, row.start, anchor(hits[best]!, row.start));
    const stop = end(plain, start, row.stop);
    return {
      spans: spans(plain, hits[best]!, start, stop),
      head: start > row.start,
      tail: stop < row.stop,
    };
  }
}
