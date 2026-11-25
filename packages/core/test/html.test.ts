import { expect } from "bun:test";
import { Html } from "../src/html";
import { Testing } from "./testing";

type Test = { name: string; html: string; expect: string };

const tests: Test[] = [
  {
    name: "named entities",
    html: "&quot;A&quot; &amp; &lt;B&gt; &apos;C&apos;&nbsp;D",
    expect: "\"A\" & <B> 'C' D",
  },
  { name: "names in any case", html: "&AMP; &Lt;", expect: "& <" },
  { name: "decimal and hex points", html: "&#39;&#x27;&#X2F;", expect: "''/" },
  { name: "a point past one unit", html: "&#x1F600;", expect: "😀" },
  {
    name: "an entity that names nothing stays as written",
    html: "&bogus; &#x110000; &#0;",
    expect: "&bogus; &#x110000; &#0;",
  },
  {
    name: "an ampersand alone stays",
    html: "A & B &; C",
    expect: "A & B &; C",
  },
  {
    name: "what a decoded entity spells is not decoded again",
    html: "&amp;lt;",
    expect: "&lt;",
  },
];

Testing.each("Html.decode", tests, (it) => {
  expect(Html.decode(it.html)).toBe(it.expect);
});
