import { expect } from "bun:test";
import { Mark } from "../src/mark";
import { Testing } from "./testing";

type Test = {
  name: string;
  sets: Mark.Mark[][];
  other?: Mark.Mark[];
  expect: [number, number][];
};

const tests: Test[] = [
  { name: "nothing is marked", sets: [], expect: [] },
  {
    name: "marks are kept by id",
    sets: [
      [
        { id: 1, value: 5 },
        { id: 2, value: 7 },
      ],
    ],
    expect: [
      [1, 5],
      [2, 7],
    ],
  },
  {
    name: "a mark moves forward",
    sets: [[{ id: 1, value: 5 }], [{ id: 1, value: 9 }]],
    expect: [[1, 9]],
  },
  {
    name: "a mark never moves back",
    sets: [[{ id: 1, value: 5 }], [{ id: 1, value: 3 }]],
    expect: [[1, 5]],
  },
  {
    name: "another source's marks stay out",
    sets: [[{ id: 1, value: 5 }]],
    other: [
      { id: 1, value: 9 },
      { id: 2, value: 9 },
    ],
    expect: [[1, 5]],
  },
];

Testing.each("Mark.set", tests, (it) => {
  const at = Testing.scope();
  const other = Testing.scope({}, "b", at.db);
  for (const marks of it.sets) Mark.set(at, marks);
  Mark.set(other, it.other ?? []);
  expect([...Mark.get(at)].toSorted((a, b) => a[0] - b[0])).toEqual(it.expect);
});
