import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { Gate } from "./Gate.tsx";
import "pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css";
import "./styles.css";
import { registerServiceWorker } from "./push.ts";
import { applyTheme } from "./theme.ts";

registerServiceWorker();
applyTheme();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Gate>{(recheck) => <App onUnauthorized={recheck} />}</Gate>
  </StrictMode>,
);
