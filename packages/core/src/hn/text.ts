export namespace Text {
  const named: Record<string, string> = {
    quot: '"',
    amp: "&",
    lt: "<",
    gt: ">",
    apos: "'",
    nbsp: " ",
  };

  function entity(raw: string, code: string): string {
    if (code[0] !== "#") return named[code.toLowerCase()] ?? raw;
    const hex = code[1] === "x" || code[1] === "X";
    const point = parseInt(code.slice(hex ? 2 : 1), hex ? 16 : 10);
    return Number.isInteger(point) && point > 0 && point <= 0x10ffff
      ? String.fromCodePoint(point)
      : raw;
  }

  export const decode = (html: string): string =>
    html.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, entity);

  export const plain = (html: string): string =>
    decode(
      html
        .replace(
          /<pre><code>([\s\S]*?)<\/code><\/pre>/g,
          (_, code: string) => `\n\n${code.replace(/\s+$/, "")}\n\n`,
        )
        .replace(/<p>/g, "\n\n")
        .replace(/<a\s[^>]*?href="([^"]*)"[^>]*>[\s\S]*?<\/a>/g, "$1")
        .replace(/<\/?i>/g, "*")
        .replace(/<[^>]*>/g, ""),
    )
      .replace(/\n{3,}/g, "\n\n")
      .trim();
}
