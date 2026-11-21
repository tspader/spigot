import { z } from "zod";
import { Fail } from "../fail";
import type { Http } from "../http";

export namespace Github {
  export const Repo = z.string().regex(/^[^/\s]+\/[^/\s]+$/);

  export const Token = z.string().min(1);

  export const Base = z.url().default("https://api.github.com");

  export type At = { api: string; repo: string; token?: string };

  export const blank = (text: string | null | undefined) =>
    text === undefined || text === null || text === "" ? null : text;

  const headers = (at: At): Record<string, string> => ({
    accept: "application/vnd.github+json",
    "user-agent": "spigot",
    "x-github-api-version": "2022-11-28",
    ...(at.token === undefined ? {} : { authorization: `Bearer ${at.token}` }),
  });

  function parse<T>(
    schema: z.ZodType<T>,
    value: unknown,
    at: { method: string; url: string },
  ): T {
    const result = schema.safeParse(value);
    if (result.success) return result.data;
    throw new Fail.Error("bad-response", {
      ...at,
      reason: z.prettifyError(result.error),
    });
  }

  export async function get<T>(
    http: Http.Client,
    at: At,
    route: string,
    schema: z.ZodType<T>,
  ): Promise<T> {
    const url = `${at.api}/repos/${at.repo}${route}`;
    const got = await http.json({ url, headers: headers(at) });
    return parse(schema, got, { method: "GET", url });
  }

  const Reply = z.object({
    data: z.unknown().optional(),
    errors: z
      .array(z.object({ type: z.string().optional(), message: z.string() }))
      .optional(),
  });

  // GraphQL counts against its own quota, and answers a refusal with a 200
  // whose errors say why. A spent quota is one of those, and its headers have
  // already held the gate until the reset, so asking again waits it out. Every
  // id comes back in the new format, which old objects do not use by default.
  export async function graphql<T>(
    http: Http.Client,
    at: At,
    query: string,
    variables: Record<string, unknown>,
    schema: z.ZodType<T>,
  ): Promise<T> {
    const url = `${at.api}/graphql`;
    const request = {
      url,
      headers: { ...headers(at), "x-github-next-global-id": "1" },
      body: JSON.stringify({ query, variables }),
      bucket: "graphql",
    };
    const where = { method: "POST", url };
    while (true) {
      const reply = parse(Reply, await http.json(request), where);
      const errors = reply.errors ?? [];
      if (errors.some((e) => e.type === "RATE_LIMITED")) continue;
      if (errors.length === 0) return parse(schema, reply.data, where);
      throw new Fail.Error("bad-response", {
        ...where,
        reason: errors.map((e) => e.message).join("; "),
      });
    }
  }
}
