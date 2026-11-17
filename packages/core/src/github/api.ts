import { z } from "zod";
import { Fail } from "../fail";
import type { Http } from "../http";
import type { Keep } from "../keep";

export namespace Api {
  export type At = { api: string; repo: string; token?: string };

  export const User = z.object({
    id: z.number().int(),
    login: z.string(),
    type: z.string(),
  });
  export type User = z.infer<typeof User>;

  export const Issue = z.object({
    number: z.number().int(),
    title: z.string(),
    body: z.string().nullish(),
    user: User.nullable(),
    created_at: z.iso.datetime(),
    state: z.string(),
    pull_request: z.unknown().optional(),
    labels: z.array(z.object({ name: z.string() })),
    reactions: z.object({ total_count: z.number().int() }).optional(),
  });
  export type Issue = z.infer<typeof Issue>;

  export const Comment = z.object({
    id: z.number().int(),
    issue_url: z.string(),
    body: z.string().nullish(),
    user: User.nullable(),
    created_at: z.iso.datetime(),
  });
  export type Comment = z.infer<typeof Comment>;

  export type Query = { since: string | null; page: number; count: number };

  export type Batch = {
    entries: (Keep.Entry & { id: number })[];
    top: string | null;
  };

  const headers = (at: At): Record<string, string> => ({
    accept: "application/vnd.github+json",
    "user-agent": "spigot",
    "x-github-api-version": "2022-11-28",
    ...(at.token === undefined ? {} : { authorization: `Bearer ${at.token}` }),
  });

  type List<T> = {
    route: string;
    kind: string;
    row: z.ZodType<T>;
    id: (row: T) => number;
    params: Record<string, string>;
  };

  const list =
    <T extends { updated_at: string }>(l: List<T>) =>
    async (http: Http.Client, at: At, q: Query): Promise<Batch> => {
      const params = new URLSearchParams({
        ...l.params,
        sort: "updated",
        direction: "asc",
        per_page: String(q.count),
        page: String(q.page),
        ...(q.since === null ? {} : { since: q.since }),
      });
      const url = `${at.api}/repos/${at.repo}${l.route}?${params}`;
      const result = z
        .array(l.row)
        .safeParse(await http.json({ url, headers: headers(at) }));
      if (!result.success)
        throw new Fail.Error("bad-response", {
          url,
          reason: z.prettifyError(result.error),
        });
      return {
        entries: result.data.map((body) => ({
          kind: l.kind,
          id: l.id(body),
          body,
        })),
        top: result.data.reduce<string | null>(
          (top, row) =>
            top === null || row.updated_at > top ? row.updated_at : top,
          null,
        ),
      };
    };

  export const issues = list({
    route: "/issues",
    kind: "issue",
    row: z.looseObject({ number: z.number().int(), updated_at: z.string() }),
    id: (row) => row.number,
    params: { state: "all" },
  });

  export const comments = list({
    route: "/issues/comments",
    kind: "comment",
    row: z.looseObject({ id: z.number().int(), updated_at: z.string() }),
    id: (row) => row.id,
    params: {},
  });
}
