import { useEffect, useState } from "react";
import * as Dialog from "./Dialog.tsx";
import { ArrowLeft, Plus, Trash2 } from "lucide-react";
import type { Project, UiCommand } from "../../../packages/core/src/types.ts";
import { useBackClose } from "./useBackClose.ts";

type Send = (cmd: UiCommand) => void;

/** Project memory: the small markdown files every thread reads. View, edit, add and delete. */
export function MemoryDialog({ open, onOpenChange, project, files, send }: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  project: Project;
  files: Array<{ name: string; content: string }> | undefined;
  send: Send;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [content, setContent] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  useBackClose(open && editing, () => setEditing(false));

  useEffect(() => {
    if (open) {
      setEditing(false);
      send({ type: "loadMemory", projectId: project.id });
    }
  }, [open, project.id, send]);

  const pick = (n: string | null) => {
    const f = files?.find((x) => x.name === n);
    setSelected(n);
    setName(f?.name ?? "");
    setContent(f?.content ?? "");
    setError(null);
    setEditing(true);
  };
  useEffect(() => {
    if (open && selected === null && files?.length) {
      // Desktop can preselect a file; phones still start with the list.
      const f = files[0]!;
      setSelected(f.name);
      setName(f.name);
      setContent(f.content);
    }
  }, [open, files]);

  const save = () => {
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) return setError("이름은 영어 소문자, 숫자, 하이픈만 쓸 수 있습니다 (예: user-prefs).");
    if (new Blob([content]).size > 8192) return setError("8KB를 넘습니다. 주제별로 나눠 주세요.");
    if (selected && selected !== name) send({ type: "deleteMemory", projectId: project.id, name: selected });
    send({ type: "writeMemory", projectId: project.id, name, content });
    setSelected(name);
    setError(null);
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content title="프로젝트 메모리" className="dialog memory" aria-describedby={undefined}>
          <p className="muted small">모든 스레드와 코디네이터가 읽는 기록입니다. 선호, 결정, 제약을 주제별 파일로 둡니다.</p>
          <div className={`memory-body ${editing ? "editing" : ""}`}>
            <div className="memory-list">
              <button className={`memory-item ${selected === null ? "on" : ""}`} onClick={() => pick(null)}>
                <Plus size={14} /> 새 메모
              </button>
              {(files ?? []).map((f) => (
                <button key={f.name} className={`memory-item ${selected === f.name ? "on" : ""}`} onClick={() => pick(f.name)}>
                  <span className="ellipsis">{f.name}</span>
                </button>
              ))}
            </div>
            <div className="memory-edit">
              <button className="btn ghost memory-back" onClick={() => setEditing(false)}><ArrowLeft size={16} /> 파일 목록</button>
              <input placeholder="파일 이름 (예: user-prefs)" value={name} onChange={(e) => setName(e.target.value.trim())} />
              <textarea value={content} placeholder={"# 한 줄 요약\n\n내용"} onChange={(e) => setContent(e.target.value)} />
              {error && <div className="warn-text small">{error}</div>}
              <div className="dialog-actions">
                {selected && (
                  <button
                    className="btn danger sm"
                    onClick={() => {
                      if (!confirm(`"${selected}" 메모를 지울까요?`)) return;
                      send({ type: "deleteMemory", projectId: project.id, name: selected });
                      pick(null);
                    }}
                  >
                    <Trash2 size={14} /> 삭제
                  </button>
                )}
                <div className="spacer" />
                <button className="btn primary sm" onClick={save} disabled={!name || !content.trim()}>저장</button>
              </div>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
