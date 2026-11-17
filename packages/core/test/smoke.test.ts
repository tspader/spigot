import { expect, test } from "bun:test";
import { Github } from "../src/github/github";
import { Keep } from "../src/keep";
import { State } from "../src/state";
import { Store } from "../src/store";
import { Testing } from "./testing";

const issue = (number: number, updated_at: string, title = `T${number}`) => ({
  number,
  updated_at,
  title,
  body: "B",
  user: { id: 9, login: "U", type: "User" },
  created_at: "2026-01-01T00:00:00Z",
  state: "open",
  labels: [],
});

const comment = (id: number, on: number, updated_at: string) => ({
  id,
  updated_at,
  issue_url: `https://x/repos/o/r/issues/${on}`,
  body: "C",
  user: { id: 9, login: "U", type: "User" },
  created_at: "2026-01-02T00:00:00Z",
});

test("a provider runs, resumes and replays against the index", async () => {
  const state: Testing.Github = {
    issues: [
      issue(1, "2026-01-01T00:00:01Z"),
      issue(2, "2026-01-01T00:00:02Z"),
    ],
    comments: [comment(10, 1, "2026-01-02T00:00:01Z")],
  };
  const fake = Testing.github(state);
  const provider = Github.provider({ page: 2, chunk: 2 });
  const b = Testing.bench(provider, {
    repo: "o/r",
    api: fake.url,
  });
  await provider.run(b.ctx);
  expect(Testing.ids(b.at, "threads")).toEqual([1, 2]);
  expect(Testing.ids(b.at, "messages")).toEqual([10]);
  expect([...Keep.pages(b.ctx.db, 10)].flat().map((e) => e.id)).toEqual([
    10, 1, 2,
  ]);
  expect(State.get(b.ctx.db, "cursor")).not.toBeNull();

  state.issues.push(issue(3, "2026-01-01T00:00:03Z"));
  state.issues[0] = issue(1, "2026-01-01T00:00:04Z", "EDITED");
  await provider.run(b.ctx);
  expect(Testing.ids(b.at, "threads")).toEqual([1, 2, 3]);
  expect(Testing.dump(b.at).threads[0]!.title).toBe("T1");

  Store.clear(b.at);
  expect(Testing.ids(b.at, "threads")).toEqual([]);
  await provider.replay!(b.ctx);
  expect(Testing.ids(b.at, "threads")).toEqual([1, 2, 3]);
  expect(Testing.ids(b.at, "messages")).toEqual([10]);
  expect(Testing.dump(b.at).threads[0]!.title).toBe("EDITED");
  expect(Keep.bad(b.ctx.db)).toEqual([]);
  fake.stop();
});
