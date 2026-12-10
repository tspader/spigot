import type { Clock } from "./clock";
import { Fail } from "./fail";
import { Http } from "./http";
import { Limit } from "./limit";
import { Provider } from "./provider";
import { Store } from "./store";

export namespace Run {
  export type Source = {
    name: string;
    provider: Provider.Any;
    config: unknown;
    index: string;
    file: string;
  };

  export type Deps = {
    http: Http.Options;
    clock: Clock.Source;
    gates: Limit.Gates;
    signal: AbortSignal;
  };

  export type Events = { emit?: (written: Store.Written) => void };

  export type Summary = Store.Written & { end: "done" | "stopped" };

  type Step = (ctx: Provider.Ctx<unknown>, at: Store.Scope) => Promise<void>;

  async function drive(
    source: Source,
    d: Deps,
    on: Events,
    step: Step,
  ): Promise<Summary> {
    const index = Store.open(source.index, true);
    const db = Provider.open(source.file);
    const at = Store.enroll(index, source.name);
    const total: Store.Written = { threads: 0, messages: 0 };
    const ctx: Provider.Ctx<unknown> = {
      config: source.config,
      db,
      emit: (batch) => {
        const written = Store.write(at, batch);
        total.threads += written.threads;
        total.messages += written.messages;
        on.emit?.(written);
      },
      http: Http.client({
        options: d.http,
        clock: d.clock,
        gates: d.gates,
        pace: source.provider.pace ?? Limit.pace,
        signal: d.signal,
      }),
      clock: d.clock,
      signal: d.signal,
    };
    return Promise.resolve()
      .then(() => step(ctx, at))
      .catch((error: unknown) => {
        if (!Fail.is(error, "stopped")) throw error;
      })
      .then(
        (): Summary => ({
          ...total,
          end: d.signal.aborted ? "stopped" : "done",
        }),
      )
      .finally(() => {
        db.close();
        index.close();
      });
  }

  const reason = (error: unknown) =>
    error instanceof Error ? error.message : String(error);

  // A run that catches up notes when and what it wrote; one that fails notes
  // when and why.
  export function once(
    source: Source,
    d: Deps,
    on: Events = {},
  ): Promise<Summary> {
    const wrote: Store.Written = { threads: 0, messages: 0 };
    const tally: Events = {
      emit: (written) => {
        wrote.threads += written.threads;
        wrote.messages += written.messages;
        on.emit?.(written);
      },
    };
    return drive(source, d, tally, (ctx, at) =>
      Promise.resolve()
        .then(() => source.provider.run(ctx))
        .then(
          () => {
            if (!d.signal.aborted) Store.synced(at, d.clock.now(), wrote);
          },
          (error: unknown) => {
            if (!Fail.is(error, "stopped"))
              Store.failed(at, d.clock.now(), reason(error));
            throw error;
          },
        ),
    );
  }

  // Rederives a source's rows from what its provider kept, fetching nothing.
  export function replay(
    source: Source,
    d: Deps,
    on: Events = {},
  ): Promise<Summary> {
    const { replay } = source.provider;
    Fail.must(replay !== undefined, "no-replay", {
      provider: source.provider.name,
    });
    return drive(source, d, on, (ctx, at) => {
      Store.clear(at);
      return replay(ctx);
    });
  }
}
