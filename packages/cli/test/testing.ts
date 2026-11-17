import { describe, test } from "bun:test";
import path from "path";
import { Fail } from "../src/config";

export namespace Testing {
  export const tmp = path.join(
    import.meta.dirname,
    "..",
    "..",
    "..",
    ".tmp",
    "cli",
  );

  export type Outcome<T> = { value: T | undefined; error: Error | undefined };

  export const outcome = <T>(fn: () => T | Promise<T>): Promise<Outcome<T>> =>
    Promise.resolve()
      .then(fn)
      .then(
        (value) => ({ value, error: undefined }),
        (error: Error) => ({ value: undefined, error }),
      );

  export const kind = (error: Error | undefined) =>
    error instanceof Fail.Error ? error.kind : error?.name;

  export function each<T extends { name: string }>(
    suite: string,
    tests: T[],
    run: (it: T) => void | Promise<void>,
  ) {
    describe(suite, () => {
      for (const it of tests) test(it.name, () => run(it));
    });
  }
}
