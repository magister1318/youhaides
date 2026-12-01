import { useEffect, useState } from "react";
import { defaultPreferences, type NotificationKind } from "../../../packages/core/src/preferences.ts";
import type { Snapshot, UiCommand } from "../../../packages/core/src/types.ts";
import { t } from "./i18n/index.ts";
import { useNotificationPermission } from "./notify.ts";
import { isRemote } from "./phone/link.ts";

const kinds: NotificationKind[] = ["approval", "decision", "done", "failed"];

export function NotificationSettings({ state, send }: { state: Snapshot; send: (cmd: UiCommand) => void }) {
  const permission = useNotificationPermission();
  const [tested, setTested] = useState(false);
  const [edits, setEdits] = useState<Partial<typeof defaultPreferences.notifications>>({});
  useEffect(() => setEdits({}), [state.preferences?.notifications]);
  const settings = { ...defaultPreferences.notifications, ...state.preferences?.notifications, ...edits };
  return (
    <section id="notifications" tabIndex={-1} className="settings-section">
      <div className="field-label">{t("notifications.heading")}</div>
      {kinds.map((kind) => <label key={kind} className="check">
        <input type="checkbox" checked={settings[kind]} onChange={(e) => {
          const enabled = e.target.checked;
          setEdits((pending) => ({ ...pending, [kind]: enabled }));
          send({ type: "setNotifications", kind, enabled });
        }} />
        {t(`notifications.${kind}`)}
      </label>)}
      {!isRemote && permission.supported && permission.permission === "default" && <button className="btn sm" onClick={permission.ask}>{t("sidebar.enable_desktop_notifications")}</button>}
      {!isRemote && <button className="btn sm" onClick={() => { send({ type: "testNotification" }); setTested(true); }}>{t("notifications.test")}</button>}
      {tested && <p className="muted small" role="status">{t("notifications.test_sent")}</p>}
    </section>
  );
}
