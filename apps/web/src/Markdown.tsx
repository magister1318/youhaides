import { t as translate } from "./i18n/index.ts";
import { createContext, memo, useContext, useRef, useState } from "react";
import ReactMarkdown, { defaultUrlTransform, type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkCjkFriendly from "remark-cjk-friendly";
import remarkCjkAutolink from "./cjk-autolink.ts";
import rehypeHighlight from "rehype-highlight";
import { Check, Copy } from "lucide-react";
import { RetryImage } from "./RetryImage.tsx";

function CodeBlock({ children, ...props }: React.HTMLAttributes<HTMLPreElement>) {
  const ref = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);
  const lang = /language-(\w+)/.exec((children as any)?.props?.className ?? "")?.[1];
  const copy = () => {
    void navigator.clipboard?.writeText(ref.current?.innerText ?? "");
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div className="codeblock">
      <div className="codeblock-bar">
        <span>{lang ?? "code"}</span>
        <button onClick={copy} aria-label={translate("conversation.copy")}>
          {copied ? <Check size={13} /> : <Copy size={13} />} {copied ? translate("markdown.copied") : translate("conversation.copy")}
        </button>
      </div>
      <pre ref={ref} {...props}>{children}</pre>
    </div>
  );
}

/** A bare long URL shows as "host/…/last-part"; the full address stays in the link and its tooltip. */
function shortUrl(href: string): string {
  try {
    const u = new URL(href);
    const last = u.pathname.split("/").filter(Boolean).pop() ?? "";
    const tail = last.length > 24 ? `${last.slice(0, 21)}…` : last;
    return `${u.host}${tail ? `/…/${tail}` : ""}`;
  } catch {
    return `${href.slice(0, 48)}…`;
  }
}

/** Opens a link inside 유하네스 (a file in a thread's folder); false leaves it an ordinary link. */
type OpenLink = (href: string) => boolean;
const LinkOpener = createContext<OpenLink | undefined>(undefined);
const ImageLinks = createContext<{ resolve?: (src: string) => string; open?: (src: string) => void }>({});

// Agents link files by local path ("C:\\…\\x.mp4", "file:///…"); the default transform would blank those.
const keepLocalPaths = (url: string) => (/^([a-z]:[\\/]|file:)/i.test(url) ? url : defaultUrlTransform(url));

const components: Components = {
  a: function Link({ node: _n, children, ...props }) {
    const openLink = useContext(LinkOpener);
    const bare = typeof children === "string" && children === props.href && children.length > 60;
    const onClick = (e: React.MouseEvent) => {
      if (props.href && openLink?.(props.href)) e.preventDefault();
    };
    return (
      <a {...props} title={props.href} target="_blank" rel="noreferrer" onClick={onClick}>
        {bare ? shortUrl(children) : children}
      </a>
    );
  },
  pre: ({ node: _n, ...props }) => <CodeBlock {...props} />,
  img: function Image({ node: _n, ...props }) {
    const links = useContext(ImageLinks);
    const src = props.src ?? "";
    const image = <RetryImage {...props} src={links.resolve?.(src) ?? src} loading="lazy" />;
    return links.open ? <button className="md-image" aria-label={translate("markdown.open", { value: props.alt || translate("outputs.image") })} onClick={(e) => { e.preventDefault(); e.stopPropagation(); links.open?.(src); }}>{image}</button> : image;
  },
  table: ({ node: _n, ...props }) => (
    <div className="table-wrap">
      <table {...props} />
    </div>
  ),
};

/** Agent text: GitHub-flavored markdown, Korean-friendly emphasis, highlighted code with a copy button. */
export const Markdown = memo(function Markdown({ text, openLink, resolveImage, openImage }: { text: string; openLink?: OpenLink; resolveImage?: (src: string) => string; openImage?: (src: string) => void }) {
  return (
    <div className="md">
      <LinkOpener.Provider value={openLink}>
        <ImageLinks.Provider value={{ resolve: resolveImage, open: openImage }}>
        <ReactMarkdown remarkPlugins={[remarkGfm, remarkCjkAutolink, remarkCjkFriendly]} rehypePlugins={[[rehypeHighlight, { detect: false }]]} components={components} urlTransform={keepLocalPaths}>
          {text}
        </ReactMarkdown>
        </ImageLinks.Provider>
      </LinkOpener.Provider>
    </div>
  );
});
