export namespace Html {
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

  // Entities as the characters they stand for; one that names nothing stays
  // as written.
  export const decode = (html: string): string =>
    html.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, entity);
}
