import { expect } from "bun:test";
import { Snippet } from "../src/snippet";
import { Testing } from "./testing";

type Line = { name: string; text: string; expect: string };

const url = "https://github.com/o/r/blob/0123456789abcdef0123456789";

const lines: Line[] = [
  { name: "a short line is whole", text: "x «A» y", expect: "x «A» y" },
  {
    name: "the line with the most distinct terms wins",
    text: "«A» one\n«A» «B» two\n«B» three",
    expect: "«A» «B» two",
  },
  {
    name: "a text without hits gives its first line",
    text: "\n\n  first  \nsecond",
    expect: "first",
  },
  {
    name: "a long line is cut around its hits at words",
    text: `${"alpha ".repeat(20)}«A» ${"omega ".repeat(60)}`,
    expect: `…${"alpha ".repeat(8)}«A» ${"omega ".repeat(30)}omega…`,
  },
  {
    name: "a markdown link keeps its words",
    text: "see [the «A» docs](https://x.example/a/b) here",
    expect: "see the «A» docs here",
  },
  {
    name: "a hit only in a link's url is dropped with it",
    text: "[docs](https://x.example/«A»)",
    expect: "docs",
  },
  {
    name: "tags go",
    text: "<details><summary>«A» 1.0</summary>",
    expect: "«A» 1.0",
  },
  {
    name: "bold markers go",
    text: "**Stability**: «A»",
    expect: "Stability: «A»",
  },
  {
    name: "a long url keeps its host and last part",
    text: `at ${url}/src/main.rs#L5 «A»`,
    expect: "at github.com/…/main.rs#L5 «A»",
  },
  {
    name: "a long url keeps the parts its hits are in",
    text: `at ${url}/«A»/b/«B».rs`,
    expect: "at github.com/…/«A»/…/«B».rs",
  },
  {
    name: "a long url's last part is cut short",
    text: `at ${url}/0123456789abcdef0123456789#L1 «A»`,
    expect: "at github.com/…/0123456789abcdef0123… «A»",
  },
  {
    name: "a short url is whole",
    text: "at https://x.example/a/b «A»",
    expect: "at https://x.example/a/b «A»",
  },
];

const marked = (text: string) =>
  text.replaceAll("«", "\x02").replaceAll("»", "\x03");

Testing.each("Snippet.line", lines, (it) => {
  expect(Snippet.line(marked(it.text))).toEqual(Testing.line(it.expect));
});
