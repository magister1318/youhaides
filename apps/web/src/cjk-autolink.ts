// GFM turns a bare address into a link up to the next space, so Korean or Japanese text
// written right after it ("https://example.com을 열어") ends up inside the link and the host.
// This plugin, run after remark-gfm, ends such a link at the first CJK character.
type Node = { type: string; url?: string; value?: string; children?: Node[] };

const CJK = /[ᄀ-ᇿ⺀-鿿가-힯豈-﫿＀-￯]/u;

function bare(link: Node): string | undefined {
  const only = link.children?.length === 1 ? link.children[0] : undefined;
  if (only?.type !== "text" || typeof only.value !== "string" || typeof link.url !== "string") return;
  const text = only.value;
  return [text, `http://${text}`, `mailto:${text}`].includes(link.url) ? text : undefined;
}

function split(parent: Node): void {
  const children = parent.children;
  if (!children) return;
  for (let i = 0; i < children.length; i++) {
    const node = children[i]!;
    if (node.type !== "link") { split(node); continue; }
    const text = bare(node);
    const cut = text ? text.search(CJK) : -1;
    if (!text || cut <= 0) continue;
    const head = text.slice(0, cut), tail = text.slice(cut);
    node.url = node.url!.slice(0, node.url!.length - tail.length);
    node.children = [{ type: "text", value: head }];
    const next = children[i + 1];
    if (next?.type === "text") next.value = tail + (next.value ?? "");
    else children.splice(i + 1, 0, { type: "text", value: tail });
  }
}

export default function remarkCjkAutolink() {
  return (tree: Node) => split(tree);
}
