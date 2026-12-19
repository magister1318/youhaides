document.addEventListener("visibilitychange",()=>document.documentElement.classList.toggle("hidden",document.hidden));
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css";
import "./styles.css";
import { applyTheme } from "./theme.ts";
import { isRemote } from "./phone/link.ts";
import { takePairFragment } from "./phone/storage.ts";

if (!isRemote && "serviceWorker" in navigator && window.isSecureContext) {
  void navigator.serviceWorker.register("/sw.js").catch(() => {});
}
applyTheme();

const root = createRoot(document.getElementById("root")!);
if (isRemote) {
  const initialPair = takePairFragment();
  void import("./phone/RemoteApp.tsx").then(({ RemoteApp }) => root.render(<RemoteApp initialPair={initialPair} />));
}
else root.render(<StrictMode><App /></StrictMode>);
