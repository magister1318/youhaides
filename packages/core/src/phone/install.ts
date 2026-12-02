import { validId, type PhoneInstall } from "./protocol.ts";

export function phoneInstall(id: string, ua: string, touchPoints: number, standalone: boolean): PhoneInstall {
  const platform = /iPhone|iPod/.test(ua) ? "iPhone"
    : /iPad/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1) ? "iPad"
    : /Android/.test(ua) ? "Android" : "Youhaness";
  const browser = /Edg(?:A|iOS)?\//.test(ua) ? "Edge"
    : /SamsungBrowser\//.test(ua) ? "Samsung Internet"
    : /(?:Chrome|CriOS)\//.test(ua) ? "Chrome"
    : /(?:Firefox|FxiOS)\//.test(ua) ? "Firefox"
    : /Safari\//.test(ua) ? "Safari" : "Browser";
  return { id, platform, browser, standalone };
}

export function validInstall(value: unknown): value is PhoneInstall {
  const install = value as PhoneInstall | undefined;
  return !!install && validId(install.id) && ["iPhone", "iPad", "Android", "Youhaness"].includes(install.platform)
    && ["Safari", "Chrome", "Firefox", "Edge", "Samsung Internet", "Browser"].includes(install.browser)
    && typeof install.standalone === "boolean";
}

export function installName(install: PhoneInstall, standaloneLabel: string, browserLabel: string): string {
  return `${install.platform} · ${install.standalone ? standaloneLabel : install.browser === "Browser" ? browserLabel : install.browser}`;
}
