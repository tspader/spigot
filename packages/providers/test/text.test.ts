import { expect } from "bun:test";
import { Text } from "../src/hn/text";
import { Testing } from "@spigot/core/testing";

type Test = { name: string; html: string; expect: string };

const tests: Test[] = [
  { name: "paragraphs", html: "A<p>B<p>C", expect: "A\n\nB\n\nC" },
  { name: "italics", html: "A <i>B</i> C", expect: "A *B* C" },
  {
    name: "links become their href",
    html: 'see <a href="https:&#x2F;&#x2F;a.b&#x2F;c" rel="nofollow">https:&#x2F;&#x2F;a.b&#x2F;...</a>',
    expect: "see https://a.b/c",
  },
  {
    name: "code keeps its indentation on its own lines",
    html: "A:<p><pre><code>  x = 1\n  y &lt; 2\n</code></pre>\nB",
    expect: "A:\n\n  x = 1\n  y < 2\n\nB",
  },
  {
    name: "named and numeric entities",
    html: "&quot;A&quot; &amp; B&#x27;s &lt;C&gt; &#39;D&#39;",
    expect: "\"A\" & B's <C> 'D'",
  },
  {
    name: "escaped tags stay text",
    html: "&lt;p&gt; is a tag",
    expect: "<p> is a tag",
  },
  {
    name: "unknown entities stay as written",
    html: "&bogus; &#x110000;",
    expect: "&bogus; &#x110000;",
  },
  { name: "other tags are dropped", html: "A<b>B</b>", expect: "AB" },
];

Testing.each("Text.plain", tests, (it) => {
  expect(Text.plain(it.html)).toBe(it.expect);
});
