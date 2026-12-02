import { ChevronLeft } from "lucide-react";
import { useState } from "react";
import { t } from "../i18n/index.ts";
import { ios } from "./push.ts";

const appIcon = `${import.meta.env.BASE_URL}apple-touch-icon.png`;

export function InstallGuide({ onClose, paired = false }: { onClose: () => void; paired?: boolean }) {
  const [apple, setApple] = useState(ios);
  return <main className="phone-page"><section className="phone-card phone-guide">
    <h1>{t("phone.add_home")}</h1>
    <div className="seg" role="group" aria-label={t("phone.platform")}>
      <button className={apple ? "on" : ""} aria-pressed={apple} onClick={() => setApple(true)}>iPhone</button>
      <button className={!apple ? "on" : ""} aria-pressed={!apple} onClick={() => setApple(false)}>Android</button>
    </div>
    <ol className="phone-guide-steps">
      <li><span className="phone-guide-number" aria-hidden="true">1</span>
        <BrowserIllustration apple={apple} /><p>{t(apple ? "phone.ios_first" : "phone.android_first")}</p></li>
      <li><span className="phone-guide-number" aria-hidden="true">2</span>
        <InstallIllustration apple={apple} /><p>{t(apple ? "phone.ios_second" : "phone.android_second")}</p></li>
      <li><span className="phone-guide-number" aria-hidden="true">3</span>
        <HomeIllustration /><p>{t(apple && paired ? "phone.ios_pair_again" : "phone.install_open")}</p></li>
    </ol>
    <button className="btn" onClick={onClose}><ChevronLeft size={16} />{t("phone.back")}</button>
  </section></main>;
}

function BrowserIllustration({ apple }: { apple: boolean }) {
  return <svg className="phone-guide-image" viewBox="0 0 124 68" aria-hidden="true">
    <rect className="guide-screen" x="4" y="4" width="116" height="60" rx="9" />
    {apple ? <>
      <path className="guide-lines" d="M16 15h41m-41 7h63m-63 7h52" />
      <rect className="guide-chrome" x="10" y="35" width="104" height="23" rx="6" />
      <path className="guide-lines" d="m26 42-4 4 4 4m10-8 4 4-4 4m50-8h10v9H86z" />
      <rect className="guide-highlight" x="50" y="37" width="24" height="19" rx="5" />
      <path className="guide-mark" d="M59 45h-2v7h10v-7h-2m-3 4V40m-3 3 3-3 3 3" />
    </> : <>
      <rect className="guide-chrome" x="10" y="10" width="104" height="23" rx="6" />
      <path className="guide-lines" d="m24 17-4 4 4 4m-4-4h9m-13 21h69m-69 7h56m-56 7h61" />
      <rect className="guide-screen" x="35" y="16" width="52" height="11" rx="5" />
      <rect className="guide-highlight" x="92" y="12" width="19" height="19" rx="5" />
      <path className="guide-mark guide-dots" d="M101.5 17h.01m-.01 4.5h.01m-.01 4.5h.01" />
    </>}
  </svg>;
}

function InstallIllustration({ apple }: { apple: boolean }) {
  return <svg className="phone-guide-image" viewBox="0 0 124 68" aria-hidden="true">
    <rect className="guide-screen" x="4" y="4" width="116" height="60" rx="9" />
    {apple ? <>
      <path className="guide-lines" d="M55 13h14m-49 12h57m-57 30h50" />
      <rect className="guide-highlight" x="11" y="32" width="102" height="16" rx="4" />
      <path className="guide-mark" d="M16 35h10v10H16zm2 5h6m-3-3v6" />
      <text x="31" y="43">{t("phone.ios_action")}</text>
    </> : <>
      <rect className="guide-chrome" x="9" y="9" width="106" height="50" rx="5" />
      <path className="guide-lines" d="M17 17h48m-48 7h54" />
      <rect className="guide-highlight" x="13" y="30" width="98" height="25" rx="4" />
      <path className="guide-mark" d="M22 35v8m-3-3 3 3 3-3m-7 6h8" />
      <text x="32" y="40">{t("phone.android_action")}</text>
      <text x="32" y="50">{t("phone.ios_action")}</text>
    </>}
  </svg>;
}

function HomeIllustration() {
  return <svg className="phone-guide-image" viewBox="0 0 124 68" aria-hidden="true">
    <rect className="guide-screen" x="4" y="4" width="116" height="60" rx="9" />
    <rect className="guide-chrome" x="16" y="17" width="19" height="19" rx="5" />
    <rect className="guide-chrome" x="89" y="17" width="19" height="19" rx="5" />
    <rect className="guide-highlight" x="46" y="11" width="32" height="32" rx="9" />
    <image href={appIcon} x="50" y="15" width="24" height="24" />
    <text x="62" y="53" textAnchor="middle">{t("appHeader.youhaness")}</text>
    <path className="guide-lines" d="M53 59h18" />
  </svg>;
}
