import { useEffect, useState } from "react";
import type { ModelChoice, ModelOption, Project } from "../../../packages/core/src/types.ts";
import * as Dialog from "./Dialog.tsx";
import { RoutineList } from "./Routines.tsx";
import { type PageCommand } from "./useYouhaness.ts";

type Send = (cmd: PageCommand) => void;

function ModelSelect({ label, models, value, onChange }: { label: string; models: ModelOption[]; value: ModelChoice | undefined; onChange: (v: ModelChoice) => void }) {
  const model = models.find((m) => m.id === value?.model) ?? null;
  const efforts = model?.efforts ?? [...new Set(models.flatMap((m) => m.efforts))];
  return (
    <div className="field-row">
      <span>{label}</span>
      <select value={value?.model ?? ""} onChange={(e) => onChange({ model: e.target.value || null, effort: value?.effort ?? null })}>
        <option value="">Codex 설정 따르기</option>
        {models.map((m) => <option key={m.id} value={m.id}>{m.displayName}</option>)}
      </select>
      <select value={value?.effort ?? ""} onChange={(e) => onChange({ model: value?.model ?? null, effort: e.target.value || null })}>
        <option value="">기본 강도</option>
        {efforts.map((e) => <option key={e} value={e}>{e}</option>)}
      </select>
    </div>
  );
}

export function ProjectSettingsDialog({ open, onOpenChange, project, location, models, mcp, send }: {
  mcp: string[] | null;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  project: Project;
  location: string;
  models: ModelOption[];
  send: Send;
}) {
  const [name, setName] = useState(project.name);
  const [instructions, setInstructions] = useState(project.instructions);
  const [defaults, setDefaults] = useState(project.defaults ?? {});
  const [allow, setAllow] = useState(project.allow ?? []);
  const [mcpOff, setMcpOff] = useState(project.mcpOff ?? []);
  const [routines, setRoutines] = useState(project.routines ?? []);
  useEffect(() => {
    if (!open) return;
    setRoutines(project.routines ?? []);
    if (!mcp) send({ type: "loadMcp" });
    setMcpOff(project.mcpOff ?? []);
    setName(project.name);
    setInstructions(project.instructions);
    setDefaults(project.defaults ?? {});
    setAllow(project.allow ?? []);
  }, [open, project]);
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content title="프로젝트 설정" className="dialog wide" aria-describedby={undefined}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              send({ type: "updateProject", projectId: project.id, name, instructions, defaults, allow, mcpOff, routines });
              onOpenChange(false);
            }}
          >
            <label>
              이름
              <input value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <label>
              프로젝트 지침
              <textarea rows={5} value={instructions} placeholder="모든 스레드와 코디네이터가 따를 규칙. 예: 답은 한국어로, main에 직접 push하지 않기" onChange={(e) => setInstructions(e.target.value)} />
              <span className="muted small">다음 메시지부터 코디네이터와 모든 스레드에 적용됩니다.</span>
            </label>
            <div className="field">
              <div className="field-label">기본 모델</div>
              <ModelSelect label="코디네이터" models={models} value={defaults.coordinator} onChange={(v) => setDefaults({ ...defaults, coordinator: v })} />
              <ModelSelect label="새 스레드" models={models} value={defaults.thread} onChange={(v) => setDefaults({ ...defaults, thread: v })} />
              <span className="muted small">스레드에서 직접 고른 모델이 있으면 그것이 우선합니다.</span>
            </div>
            <div className="field">
              <div className="field-label">묻지 않고 허용</div>
              {allow.length === 0 ? (
                <span className="muted small">없습니다. 승인 카드에서 "프로젝트에서 항상 허용"을 고르면 여기에 생깁니다.</span>
              ) : (
                <ul className="allow-list">
                  {allow.map((r) => (
                    <li key={r.key}>
                      <span>{r.label}</span>
                      <button type="button" className="link small" onClick={() => setAllow(allow.filter((x) => x.key !== r.key))}>지우기</button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="field">
              <div className="field-label">이 프로젝트에서 쓰는 MCP 서버</div>
              {!mcp ? (
                <span className="muted small">불러오는 중…</span>
              ) : mcp.length === 0 ? (
                <span className="muted small">유하네스에 추가한 MCP 서버가 없습니다.</span>
              ) : (
                <div className="mcp-toggles">
                  {mcp.map((n) => (
                    <label key={n} className="check">
                      <input type="checkbox" checked={!mcpOff.includes(n)} onChange={(e) => setMcpOff(e.target.checked ? mcpOff.filter((x) => x !== n) : [...mcpOff, n])} />
                      {n}
                    </label>
                  ))}
                  <span className="muted small">새로 시작하는 스레드부터 적용됩니다. PC에만 있는 서버는 그 PC 설정을 따릅니다.</span>
                </div>
              )}
            </div>
            <div className="field">
              <div className="field-label">반복 작업</div>
              <RoutineList
                routines={routines}
                onChange={setRoutines}
                saved={new Set((project.routines ?? []).map((r) => r.id))}
                onRunNow={(routineId) => (send({ type: "runRoutine", projectId: project.id, routineId }), onOpenChange(false))}
              />
            </div>
            <LocationField project={project} location={location} send={send} />
            <div className="dialog-actions">
              <Dialog.Close asChild>
                <button type="button" className="btn ghost">취소</button>
              </Dialog.Close>
              <button type="submit" className="btn primary">저장</button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Where the project works: its repository (cloud) or its folder on its PC, which can be changed. */
function LocationField({ project, location, send }: { project: Project; location: string; send: Send }) {
  const cloud = !project.repoPath;
  const now = (cloud ? project.repoUrl : project.repoPath) ?? "";
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(now);
  useEffect(() => setValue(now), [now]);
  if (!editing) {
    return (
      <div className="muted small">
        위치: <code>{location}</code> <button type="button" className="link small" onClick={() => setEditing(true)}>바꾸기</button>
      </div>
    );
  }
  return (
    <div className="field">
      <div className="field-label">{cloud ? "저장소 주소" : "폴더 경로"}</div>
      <input value={value} placeholder={cloud ? "https://github.com/… (비우면 저장소 없이)" : "그 PC의 폴더 경로"} onChange={(e) => setValue(e.target.value)} />
      <span className="muted small">코디네이터는 새 위치에서 다시 시작합니다(대화는 그대로). 이미 있던 스레드는 원래 위치에서 계속합니다.{cloud ? "" : " 클라우드와 PC 폴더 사이를 바꾸려면 새 프로젝트를 만드세요."}</span>
      <div className="row-actions">
        <button type="button" className="btn ghost sm" onClick={() => (setEditing(false), setValue(now))}>취소</button>
        <button type="button" className="btn sm" disabled={value.trim() === now || (!cloud && !value.trim())} onClick={() => (send({ type: "moveProject", projectId: project.id, ...(cloud ? { repoUrl: value } : { repoPath: value }) }), setEditing(false))}>위치 바꾸기</button>
      </div>
    </div>
  );
}
