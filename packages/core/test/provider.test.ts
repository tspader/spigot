import { expect } from "bun:test";
import { Provider } from "../src/provider";
import { Testing } from "./testing";

type Test = {
  name: string;
  text: string | null | undefined;
  expect: string | null;
};

const tests: Test[] = [
  { name: "a text stays", text: "A", expect: "A" },
  { name: "a space is a text", text: " ", expect: " " },
  { name: "an empty text is none", text: "", expect: null },
  { name: "no text is none", text: null, expect: null },
  { name: "a text left out is none", text: undefined, expect: null },
];

Testing.each("Provider.blank", tests, (it) => {
  expect(Provider.blank(it.text)).toBe(it.expect);
});
