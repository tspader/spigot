import type { Store } from "./store";
import { todo } from "./todo";

export namespace Thread {
  export type Head = {
    id: number;
    container: string | null;
    by: string | null;
    time: number | null;
    title: string | null;
    text: string | null;
    link: string | null;
    score: number | null;
    extra: string | null;
    gone: number;
  };

  export type Post = {
    id: number;
    parent: number | null;
    by: string | null;
    time: number | null;
    text: string | null;
    gone: number;
  };

  export type Node = { post: Post; children: Node[]; size: number };

  export type At = { thread: number } | { message: number };

  export type Tree = {
    head: Head | null;
    path: Post[];
    focus: Post | null;
    replies: Node[];
  };

  export type Options = {
    limit: number;
    depth: number;
    after?: number;
    gone: boolean;
  };

  export const defaults: Options = { limit: 50, depth: 3, gone: false };

  export type Row = {
    post: Post;
    depth: number;
    replies: number;
    folded: number;
  };

  export type Window = {
    head: Head | null;
    path: Post[];
    focus: Post | null;
    replies: number;
    rows: Row[];
    offset: number;
    total: number;
    next: number | null;
    gone: number;
  };

  export const load = (scope: Store.Scope, at: At): Tree => todo();

  export const window = (tree: Tree, o: Options): Window => todo();
}
