import { expect } from "bun:test";
import { Task } from "../src/task";
import { Testing } from "./testing";

type Test = {
  name: string;
  sets: Partial<Task.State>[];
  other?: Partial<Task.State>[];
  expect: Task.State;
};

const idle: Task.State = { cursor: null, done: null };

const tests: Test[] = [
  { name: "nothing has run", sets: [], expect: idle },
  {
    name: "a patch touches only its fields",
    sets: [{ cursor: "A" }, { done: 1 }],
    expect: { cursor: "A", done: 1 },
  },
  {
    name: "a field can be cleared",
    sets: [{ cursor: "A" }, { cursor: null }],
    expect: idle,
  },
  {
    name: "another source's task stays out",
    sets: [{ cursor: "A" }],
    other: [{ cursor: "B", done: 1 }],
    expect: { ...idle, cursor: "A" },
  },
];

Testing.each("Task.set", tests, (it) => {
  const at = Testing.scope();
  const other = Testing.scope({}, "b", at.db);
  for (const patch of it.sets) Task.set(at, patch);
  for (const patch of it.other ?? []) Task.set(other, patch);
  expect(Task.get(at)).toEqual(it.expect);
});
