import { Html } from "@spigot/core/sdk";

export namespace Text {
  export const plain = (html: string): string =>
    Html.decode(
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
