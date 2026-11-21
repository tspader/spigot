import { z } from "zod";
import type { Http } from "../../http";
import type { Keep } from "../../keep";
import { Github } from "../github";

export namespace Api {
  export const Actor = z.object({
    __typename: z.string(),
    login: z.string(),
    databaseId: z.number().int().nullish(),
  });
  export type Actor = z.infer<typeof Actor>;

  export const Discussion = z.object({
    number: z.number().int(),
    title: z.string(),
    body: z.string(),
    author: Actor.nullable(),
    createdAt: z.iso.datetime(),
    category: z.object({ id: z.string(), name: z.string() }),
  });
  export type Discussion = z.infer<typeof Discussion>;

  export const Comment = z.object({
    databaseId: z.number().int(),
    body: z.string(),
    author: Actor.nullable(),
    createdAt: z.iso.datetime(),
    discussion: z.object({ number: z.number().int() }),
    replyTo: z.object({ databaseId: z.number().int() }).nullable(),
  });
  export type Comment = z.infer<typeof Comment>;

  export type Sizes = { page: number; comments: number; replies: number };

  export type Page = {
    entries: (Keep.Entry & { id: number })[];
    end: string | null;
    more: boolean;
  };

  // Every field a payload might be read for later is asked for now, so that
  // reading more of it never needs the source again.
  const fragments = {
    actor: `
fragment actor on Actor {
  __typename login
  ... on User { databaseId }
  ... on Bot { databaseId }
  ... on Mannequin { databaseId }
  ... on Organization { databaseId }
}`,
    discussion: `
fragment discussion on Discussion {
  id databaseId number url title body
  createdAt updatedAt lastEditedAt publishedAt
  author { ...actor } authorAssociation
  category { id name slug }
  closed closedAt stateReason locked
  isAnswered answerChosenAt answer { databaseId }
  upvoteCount
  labels(first: 20) { nodes { name } }
  poll { question totalVoteCount options(first: 20) { nodes { option totalVoteCount } } }
}`,
    comment: `
fragment comment on DiscussionComment {
  id databaseId url body
  createdAt updatedAt lastEditedAt publishedAt deletedAt
  author { ...actor } authorAssociation
  isAnswer isMinimized minimizedReason upvoteCount
  discussion { number }
  replyTo { databaseId }
}`,
    comments: `
fragment comments on DiscussionCommentConnection {
  pageInfo { hasNextPage endCursor }
  nodes {
    ...comment
    replies(first: $replies) { pageInfo { hasNextPage endCursor } nodes { ...comment } }
  }
}`,
  };

  // GraphQL refuses a query that defines a fragment it does not use.
  const query = (body: string, uses: (keyof typeof fragments)[]) =>
    [body, ...uses.map((name) => fragments[name])].join("\n");

  const queries = {
    discussions: query(
      `
query($owner: String!, $name: String!, $after: String, $first: Int!, $comments: Int!, $replies: Int!) {
  repository(owner: $owner, name: $name) {
    discussions(first: $first, after: $after, orderBy: {field: UPDATED_AT, direction: ASC}) {
      pageInfo { hasNextPage endCursor }
      nodes { ...discussion comments(first: $comments) { ...comments } }
    }
  }
}`,
      ["actor", "discussion", "comment", "comments"],
    ),
    comments: query(
      `
query($id: ID!, $after: String, $first: Int!, $replies: Int!) {
  node(id: $id) { ... on Discussion { comments(first: $first, after: $after) { ...comments } } }
}`,
      ["actor", "comment", "comments"],
    ),
    replies: query(
      `
query($id: ID!, $after: String, $first: Int!) {
  node(id: $id) {
    ... on DiscussionComment {
      replies(first: $first, after: $after) { pageInfo { hasNextPage endCursor } nodes { ...comment } }
    }
  }
}`,
      ["actor", "comment"],
    ),
  };

  const Info = z.object({
    hasNextPage: z.boolean(),
    endCursor: z.string().nullable(),
  });
  type Info = z.infer<typeof Info>;

  const paged = <T extends z.ZodType>(node: T) =>
    z.object({ pageInfo: Info, nodes: z.array(node) });

  // The crawl checks only what it steers by; the rest is read from what was kept.
  const Row = z.looseObject({ id: z.string(), databaseId: z.number().int() });
  type Row = z.infer<typeof Row>;

  const Replied = Row.extend({ replies: paged(Row) });
  type Replied = z.infer<typeof Replied>;

  const Listed = z.looseObject({
    id: z.string(),
    number: z.number().int(),
    comments: paged(Replied),
  });
  type Listed = z.infer<typeof Listed>;

  const Discussions = z.object({
    repository: z.object({ discussions: paged(Listed) }),
  });

  const Comments = z.object({
    node: z.object({ comments: paged(Replied) }),
  });

  const Replies = z.object({ node: z.object({ replies: paged(Row) }) });

  const most = 100;

  // Follows a connection past the page it came on to its end.
  async function rest<T>(
    first: { pageInfo: Info; nodes: T[] },
    next: (after: string | null) => Promise<{ pageInfo: Info; nodes: T[] }>,
  ): Promise<T[]> {
    const state = { page: first, nodes: [...first.nodes] };
    while (state.page.pageInfo.hasNextPage) {
      state.page = await next(state.page.pageInfo.endCursor);
      state.nodes.push(...state.page.nodes);
    }
    return state.nodes;
  }

  const replies = (http: Http.Client, at: Github.At, comment: Replied) =>
    rest(comment.replies, async (after) => {
      const got = await Github.graphql(
        http,
        at,
        queries.replies,
        { id: comment.id, after, first: most },
        Replies,
      );
      return got.node.replies;
    });

  const comments = (
    http: Http.Client,
    at: Github.At,
    s: Sizes,
    discussion: Listed,
  ) =>
    rest(discussion.comments, async (after) => {
      const got = await Github.graphql(
        http,
        at,
        queries.comments,
        { id: discussion.id, after, first: most, replies: s.replies },
        Comments,
      );
      return got.node.comments;
    });

  // A page of discussions comes with all of their comments and replies, each
  // its own entry, however many more requests that takes.
  export async function page(
    http: Http.Client,
    at: Github.At,
    s: Sizes,
    after: string | null,
  ): Promise<Page> {
    const [owner, name] = at.repo.split("/");
    const got = await Github.graphql(
      http,
      at,
      queries.discussions,
      {
        owner,
        name,
        after,
        first: s.page,
        comments: s.comments,
        replies: s.replies,
      },
      Discussions,
    );
    const { pageInfo, nodes } = got.repository.discussions;
    const entries: Page["entries"] = [];
    for (const discussion of nodes) {
      const { comments: _, ...body } = discussion;
      entries.push({ kind: "discussion", id: body.number, body });
      for (const comment of await comments(http, at, s, discussion)) {
        const { replies: __, ...top } = comment;
        entries.push({ kind: "comment", id: top.databaseId, body: top });
        for (const reply of await replies(http, at, comment))
          entries.push({ kind: "comment", id: reply.databaseId, body: reply });
      }
    }
    return { entries, end: pageInfo.endCursor, more: pageInfo.hasNextPage };
  }
}
