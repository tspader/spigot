import { Text as Html } from "../hn/text";

export namespace Text {
  type Line = { depth: number; text: string };

  type Open = { tag: string; pre: boolean };

  type Link = { href: string | null; text: string };

  const hidden = new Set(["style", "script", "head", "title"]);

  const blocks = new Set([
    "div",
    "blockquote",
    "pre",
    "ul",
    "ol",
    "li",
    "table",
    "tr",
    "hr",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
  ]);

  const empty = new Set(["br", "img", "hr", "meta", "input", "wbr", "link"]);

  const token =
    /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b([^>]*)>|([^<]+)|</g;

  const href = (attrs: string): string | null => {
    const raw = /\bhref\s*=\s*"([^"]*)"/i.exec(attrs)?.[1];
    return raw === undefined || raw === "" ? null : Html.decode(raw);
  };

  // An address as a mail's text tends to write it, without its scheme.
  const bare = (url: string) =>
    url.replace(/^[a-z]+:(\/\/)?/i, "").replace(/\/$/, "");

  const preformed = (tag: string, attrs: string) =>
    tag === "pre" || /white-space\s*:\s*pre/i.test(attrs);

  // Mail as Groups shows it: a div or a br ends a line, a paragraph stands
  // apart, a blockquote is quoted with >, and whitespace collapses except
  // where the mail kept it as written. A link whose text is not its address
  // keeps the address after it.
  export function plain(html: string): string {
    const state = {
      lines: [] as Line[],
      line: { depth: 0, text: "" } as Line,
      depth: 0,
      hide: 0,
      open: [] as Open[],
      links: [] as Link[],
    };
    const pre = () => state.open.some((o) => o.pre);
    const blank = (line: Line | undefined) =>
      line === undefined || line.text.trim() === "";
    const cut = () => {
      const line = state.line;
      if (line.text === "") line.depth = state.depth;
      if (!blank(line) || !blank(state.lines.at(-1)))
        state.lines.push({ depth: line.depth, text: line.text.trimEnd() });
      state.line = { depth: state.depth, text: "" };
    };
    const end = () => {
      if (state.line.text.trim() !== "") cut();
      else state.line = { depth: state.depth, text: "" };
    };
    const gap = () => {
      end();
      if (!blank(state.lines.at(-1)))
        state.lines.push({ depth: state.depth, text: "" });
    };
    const put = (text: string) => {
      if (state.line.text === "") {
        state.line.depth = state.depth;
        text = text.trimStart();
      }
      state.line.text += text;
      for (const link of state.links) link.text += text;
    };
    const words = (raw: string) => {
      const text = Html.decode(raw);
      if (!pre()) {
        const spaced = text.replace(/\s+/g, " ");
        return put(state.line.text.endsWith(" ") ? spaced.trimStart() : spaced);
      }
      text
        .replace(/\r\n?/g, "\n")
        .split("\n")
        .forEach((part, i) => {
          if (i > 0) cut();
          state.line.text += part;
          for (const link of state.links) link.text += part;
        });
    };
    const opened = (tag: string, attrs: string) => {
      if (hidden.has(tag)) state.hide += 1;
      if (tag === "br") return cut();
      if (tag === "p") gap();
      else if (blocks.has(tag)) end();
      if (tag === "blockquote") state.depth += 1;
      if (tag === "li") put("- ");
      if (tag === "td" || tag === "th") put(" ");
      if (tag === "a") state.links.push({ href: href(attrs), text: "" });
      if (!empty.has(tag)) state.open.push({ tag, pre: preformed(tag, attrs) });
    };
    const left = (o: Open) => {
      if (hidden.has(o.tag)) state.hide -= 1;
      if (o.tag === "a") {
        const link = state.links.pop()!;
        if (link.href !== null && !link.text.includes(bare(link.href)))
          put(` (${link.href})`);
      }
      if (o.tag === "p") gap();
      else if (blocks.has(o.tag)) end();
      if (o.tag === "blockquote") state.depth -= 1;
    };
    // A tag closed past others that were left open closes them too.
    const closed = (tag: string) => {
      const at = state.open.findLastIndex((o) => o.tag === tag);
      if (at === -1) return;
      for (const o of state.open.splice(at).toReversed()) left(o);
    };
    for (const m of html.matchAll(token)) {
      const [whole, close, name, attrs, text] = m;
      if (whole.startsWith("<!--")) continue;
      if (name !== undefined) {
        const tag = name.toLowerCase();
        if (state.hide > 0 && !hidden.has(tag)) continue;
        if (close === "/") closed(tag);
        else opened(tag, attrs ?? "");
        continue;
      }
      if (state.hide === 0) words(text ?? whole);
    }
    end();
    const lines = state.lines;
    const first = lines.findIndex((l) => !blank(l));
    const last = lines.findLastIndex((l) => !blank(l));
    return lines
      .slice(first, last + 1)
      .map((l) => `${"> ".repeat(l.depth)}${l.text}`.trimEnd())
      .join("\n");
  }
}
