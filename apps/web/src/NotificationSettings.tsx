import { useEffect, useState } from "react";
import * as Dialog from "./Dialog.tsx";
import type { DailyDigest, NotificationPreferences } from "../../../packages/core/src/notifications.ts";
import { deviceNotificationPreferences } from "./notificationPreferences.ts";

export function NotificationSettings({ onDigest }: { onDigest: () => void }) {
  const [prefs, setPrefs] = useState<NotificationPreferences>(), [note, setNote] = useState(""), [saving, setSaving] = useState(false);
  useEffect(() => { const ctl = new AbortController(); void fetch("/api/notifications", { signal: ctl.signal }).then(async (r) => { if (r.ok) setPrefs(deviceNotificationPreferences(await r.json())); }).catch(() => {}); return () => ctl.abort(); }, []);
  const save = async () => {
    if (!prefs) return;
    setSaving(true);
    try {
      const res = await fetch("/api/notifications", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(prefs) });
      if (!res.ok) throw new Error(await res.text()); setPrefs(await res.json()); setNote("알림 설정을 저장했습니다.");
    } catch (e) { setNote((e as Error).message); } finally { setSaving(false); }
  };
  return <NotificationSettingsSections prefs={prefs} onChange={setPrefs} onSave={() => void save()} onDigest={onDigest} saving={saving} note={note} />;
}

export function NotificationSettingsSections({ prefs, onChange, onSave, onDigest, saving, note }: {
  prefs?: NotificationPreferences; onChange: (prefs: NotificationPreferences) => void; onSave: () => void;
  onDigest: () => void; saving: boolean; note: string;
}) {
  // Keep navigation targets mounted while the preferences are loading.
  return <>
    <section id="quiet-hours" tabIndex={-1} aria-labelledby="quiet-hours-heading" className="settings-section notification-settings">
      <h3 id="quiet-hours-heading" className="field-label">방해 금지 시간</h3>
      {prefs ? <>
        <label className="check"><input type="checkbox" checked={prefs.quiet.enabled} onChange={(e) => onChange({ ...prefs, quiet: { ...prefs.quiet, enabled: e.target.checked } })} />방해 금지 시간 사용</label>
        <div className="settings-row"><label>시작 <input type="time" value={prefs.quiet.start} onChange={(e) => onChange({ ...prefs, quiet: { ...prefs.quiet, start: e.target.value } })} /></label><label>끝 <input type="time" value={prefs.quiet.end} onChange={(e) => onChange({ ...prefs, quiet: { ...prefs.quiet, end: e.target.value } })} /></label></div>
        <label className="check"><input type="checkbox" checked={prefs.quiet.approvals} onChange={(e) => onChange({ ...prefs, quiet: { ...prefs.quiet, approvals: e.target.checked } })} />승인 요청은 바로 알림</label>
      </> : <p className="muted small">불러오는 중…</p>}
    </section>
    <section id="daily-digest" tabIndex={-1} aria-labelledby="daily-digest-heading" className="settings-section notification-settings">
      <h3 id="daily-digest-heading" className="field-label">하루 요약</h3>
      {prefs ? <>
        <label className="check"><input type="checkbox" checked={prefs.digest.enabled} onChange={(e) => onChange({ ...prefs, digest: { ...prefs.digest, enabled: e.target.checked } })} />하루 요약 받기</label>
        <label>요약 시간 <input type="time" value={prefs.digest.time} onChange={(e) => onChange({ ...prefs, digest: { ...prefs.digest, time: e.target.value } })} /></label>
        <p className="muted small">시간대: {prefs.zone} (이 기기)</p>
        <div className="row-actions"><button className="btn" disabled={saving} onClick={onSave}>저장</button><button className="btn" onClick={onDigest}>하루 요약</button></div><p role="status" className="muted small">{note}</p>
      </> : <p className="muted small">불러오는 중…</p>}
    </section>
  </>;
}
export function DigestDialog({ onClose, onThread }: { onClose: () => void; onThread: (id: string) => void }) {
  const [digests, setDigests] = useState<DailyDigest[]>(), [error, setError] = useState("");
  useEffect(() => { const ctl = new AbortController(); void fetch("/api/digests", { signal: ctl.signal, cache: "no-store" }).then(async (r) => { if (!r.ok) throw new Error(await r.text()); setDigests((await r.json()).digests); }).catch((e) => { if (!ctl.signal.aborted) setError(e.message); }); return () => ctl.abort(); }, []);
  const labels = { finished: "완료", waiting: "승인·검토 대기", failed: "실패", queued: "지시 대기" };
  return <Dialog.Root open onOpenChange={(v) => { if (!v) onClose(); }}><Dialog.Portal><Dialog.Overlay className="overlay" /><Dialog.Content title="하루 요약" className="dialog wide digest-dialog" aria-describedby={undefined}>
    {error || (!digests ? <p>불러오는 중…</p> : !digests.length ? <p className="muted">아직 요약이 없습니다. 설정에서 요약 시간을 정해 주세요.</p> : digests.map((d) => <section className="settings-section" key={d.id}><h3>{new Date(d.at).toLocaleString("ko-KR")}</h3>
      {!d.items.length && <p className="muted">확인할 일이 없습니다.</p>}{[...new Set(d.items.map((i) => i.projectId))].map((pid) => <div key={pid}><h4>{d.items.find((i) => i.projectId === pid)?.project}</h4>{d.items.filter((i) => i.projectId === pid).map((i) => <button className="digest-item" key={i.threadId} onClick={() => { onThread(i.threadId); onClose(); }}><span>{i.title}</span><span className="muted small">{i.kinds.map((k) => `${labels[k]}${k === "queued" ? ` ${i.queued}` : ""}`).join(" · ")}</span></button>)}</div>)}{d.omitted > 0 && <p>그 외 {d.omitted}개는 현황판에서 확인해 주세요.</p>}
    </section>))}
  </Dialog.Content></Dialog.Portal></Dialog.Root>;
}
