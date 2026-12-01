import { useState } from "react";

/** Light, dark, or whatever the system uses; kept on this device. */
export type Theme = "system" | "light" | "dark";
const KEY = "youhaness.theme";

function read(): Theme {
  try {
    const t = localStorage.getItem(KEY);
    return t === "light" || t === "dark" ? t : "system";
  } catch {
    return "system";
  }
}

export function applyTheme(t: Theme = read()): void {
  if (t === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
}

export function useTheme(): [Theme, (t: Theme) => void] {
  const [theme, setTheme] = useState(read);
  return [
    theme,
    (t) => {
      try {
        if (t === "system") localStorage.removeItem(KEY);
        else localStorage.setItem(KEY, t);
      } catch {
        // Not kept; it still applies until the page reloads.
      }
      applyTheme(t);
      setTheme(t);
    },
  ];
}
