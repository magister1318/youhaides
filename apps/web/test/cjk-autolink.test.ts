import assert from "node:assert/strict";
import { test } from "node:test";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkCjkAutolink from "../src/cjk-autolink.ts";

const links = (markdown: string) => {
  const tree = unified().use(remarkParse).use(remarkGfm).use(remarkCjkAutolink).runSync(unified().use(remarkParse).use(remarkGfm).parse(markdown)) as any;
  const found: Array<{ url: string; text: string }> = [];
  const walk = (n: any) => { if (n.type === "link") found.push({ url: n.url, text: n.children.map((c: any) => c.value).join("") }); n.children?.forEach(walk); };
  walk(tree);
  return { found, text: JSON.stringify(tree) };
};

test("a bare link stops at Korean or Japanese text written right after it", () => {
  assert.deepEqual(links("https://example.com을 열어 주세요").found, [{ url: "https://example.com", text: "https://example.com" }]);
  assert.deepEqual(links("www.example.com/a에서").found, [{ url: "http://www.example.com/a", text: "www.example.com/a" }]);
  assert.deepEqual(links("https://example.com/path를確認").found, [{ url: "https://example.com/path", text: "https://example.com/path" }]);
  assert.match(links("https://example.com을 열어").text, /"value":"을 열어"/);
});

test("ordinary links are left alone", () => {
  assert.deepEqual(links("see https://example.com/a?b=1 now").found, [{ url: "https://example.com/a?b=1", text: "https://example.com/a?b=1" }]);
  assert.deepEqual(links("[문서](https://example.com/한글)").found, [{ url: "https://example.com/한글", text: "문서" }]);
});
