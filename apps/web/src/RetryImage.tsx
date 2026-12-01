import { useEffect, useState, type ImgHTMLAttributes } from "react";

/** A hub copy can briefly lag a page's history; give it time before showing a broken image. */
export function RetryImage(props: ImgHTMLAttributes<HTMLImageElement>) {
  if (!isSameOriginImage(props.src, window.location.href)) return <img {...props} />;
  return <RetryingImage key={props.src} {...props} />;
}

export function isSameOriginImage(src: string | undefined, base: string): boolean {
  if (!src) return false;
  try {
    const url = new URL(src, base);
    return /^https?:$/.test(url.protocol) && url.origin === new URL(base).origin;
  } catch {
    return false;
  }
}

function RetryingImage({ src, onError, style, ...props }: ImgHTMLAttributes<HTMLImageElement>) {
  const [attempt, setAttempt] = useState(0);
  const [waiting, setWaiting] = useState(false);
  const [url, setUrl] = useState(src);
  useEffect(() => {
    if (!waiting || !src) return;
    const timer = setTimeout(() => {
      const next = new URL(src, window.location.href);
      next.searchParams.set("ade_retry", `${Date.now()}-${attempt + 1}`);
      setUrl(next.href);
      setAttempt((n) => n + 1);
      setWaiting(false);
    }, 1000 * 2 ** attempt);
    return () => clearTimeout(timer);
  }, [waiting, attempt, src]);
  return <img {...props} src={url} style={{ ...style, ...(waiting ? { visibility: "hidden" } : {}) }} onError={(e) => {
    if (attempt < 3 && src && !/^(data|blob):/.test(src)) setWaiting(true);
    else onError?.(e);
  }} />;
}
