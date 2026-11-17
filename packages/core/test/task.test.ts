import { expect } from "bun:test";
import { Task } from "../src/task";
import { Testing } from "./testing";

type Test = {
  name: string;
  sets: [Task.Op, Partial<Task.State>][];
  other?: [Task.Op, Partial<Task.State>][];
  expect: Task.Tasks;
};

const idle: Task.State = { cursor: null, wait: null, done: null };

const tests: Test[] = [
  { name: "nothing has run", sets: [], expect: { tail: idle, scan: idle } },
  {
    name: "a patch touches only its fields and its op",
    sets: [
      ["tail", { cursor: "A", done: 1 }],
      ["tail", { wait: 2 }],
    ],
    expect: { tail: { cursor: "A", wait: 2, done: 1 }, scan: idle },
  },
  {
    name: "a field can be cleared",
    sets: [
      ["scan", { cursor: "A" }],
      ["scan", { cursor: null }],
    ],
    expect: { tail: idle, scan: idle },
  },
  {
    name: "another source's tasks stay out",
    sets: [["tail", { cursor: "A" }]],
    other: [["tail", { cursor: "B", done: 1 }]],
    expect: { tail: { ...idle, cursor: "A" }, scan: idle },
  },
];

Testing.each("Task.set", tests, (it) => {
  const at = Testing.scope();
  const other = Testing.scope({}, "b", at.db);
  for (const [op, patch] of it.sets) Task.set(at, op, patch);
  for (const [op, patch] of it.other ?? []) Task.set(other, op, patch);
  expect(Task.get(at)).toEqual(it.expect);
});
