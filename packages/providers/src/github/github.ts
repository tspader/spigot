import { z } from "zod";
import { Fail, Http } from "@spigot/core/sdk";

export namespace Github {
  export const Repo = z.string().regex(/^[^/\s]+\/[^/\s]+$/);

  export const Token = z.string().min(1);

  export const Base = z.url().default("https://api.github.com");

  export type At = { api: string; repo: string; token?: string };

  const headers = (at: At): Record<string, string> => ({
    accept: "application/vnd.github+json",
    "user-agent": "spigot",
    "x-github-api-version": "2022-11-28",
    ...(at.token === undefined ? {} : { authorization: `Bearer ${at.token}` }),
  });

  export const get = <T>(
    http: Http.Client,
    at: At,
    route: string,
    schema: z.ZodType<T>,
  ): Promise<T> =>
    http.read(
      { url: `${at.api}/repos/${at.repo}${route}`, headers: headers(at) },
      schema,
    );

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
    const request = {
      url: `${at.api}/graphql`,
      headers: { ...headers(at), "x-github-next-global-id": "1" },
      body: JSON.stringify({ query, variables }),
      bucket: "graphql",
    };
    while (true) {
      const reply = await http.read(request, Reply);
      const errors = reply.errors ?? [];
      if (errors.some((e) => e.type === "RATE_LIMITED")) continue;
      if (errors.length === 0) return Http.shaped(schema, reply.data, request);
      throw new Fail.Error("bad-response", {
        method: Http.method(request),
        url: request.url,
        reason: errors.map((e) => e.message).join("; "),
      });
    }
  }
}
