import assert from "node:assert/strict";
import { test } from "node:test";
import { isSameOriginImage, RetryImage } from "../src/RetryImage.tsx";

const base = "https://hub.example/chat/thread";

test("hub images retry only when their resolved origin matches the page", () => {
  for (const src of ["/files/project/image.png", "../files/image.png?download=1", "https://hub.example/files/image.png", "//hub.example/files/image.png"]) {
    assert.equal(isSameOriginImage(src, base), true, src);
  }
  for (const src of [undefined, "", "https://external.example/image.png", "//external.example/image.png", "http://hub.example/image.png", "https://hub.example:444/image.png", "data:image/png;base64,YQ==", "blob:https://hub.example/id", "https://["]) {
    assert.equal(isSameOriginImage(src, base), false, src);
  }
});

test("external markdown images keep their URL and native error behavior", (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { location: { href: base } } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else delete (globalThis as any).window;
  });
  const onError = () => {};
  const src = "https://images.example/photo.png?signature=original#image";
  const image = RetryImage({ src, alt: "external", loading: "lazy", onError });
  assert.equal(image.type, "img", "external URLs use a plain image without retry state or timers");
  assert.equal(image.props.src, src);
  assert.equal(image.props.onError, onError);
  assert.equal(image.props.loading, "lazy");
  assert.equal(typeof RetryImage({ src: "/files/project/photo.png" }).type, "function");
});
