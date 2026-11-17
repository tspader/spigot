import { expect } from "bun:test";
import { Id } from "../src/id";
import { Testing } from "./testing";

type Test = { name: string; parts: Id.Part[]; expect: number };

const tests: Test[] = [
  { name: "one string", parts: ["A"], expect: 7411354488373578 },
  { name: "a number and a string", parts: [1, "A"], expect: 5429786383007555 },
  {
    name: "a number is not its digits",
    parts: ["1", "A"],
    expect: 219676981141864,
  },
  {
    name: "parts keep their boundaries",
    parts: ["A", "BC"],
    expect: 1008574548287985,
  },
  {
    name: "the same letters split elsewhere",
    parts: ["AB", "C"],
    expect: 838506188380471,
  },
];

Testing.each("Id.hash", tests, (it) => {
  expect(Id.hash(...it.parts)).toBe(it.expect);
});
