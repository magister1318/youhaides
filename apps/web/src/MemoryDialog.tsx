import { t as translate } from "./i18n/index.ts";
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
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) return setError(translate("memoryDialog.use_lowercase_letters_numbers_and_hyphens_e"));
    if (new Blob([content]).size > 8192) return setError(translate("memoryDialog.this_exceeds_8_kb_split_it_by"));
    if (selected && selected !== name) send({ type: "deleteMemory", projectId: project.id, name: selected });
    send({ type: "writeMemory", projectId: project.id, name, content });
    setSelected(name);
    setError(null);
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content title={translate("appHeader.project_memory")} className="dialog memory" aria-describedby={undefined}>
          <p className="muted small">{translate("memoryDialog.all_threads_and_the_coordinator_can_read")}</p>
          <div className={`memory-body ${editing ? "editing" : ""}`}>
            <div className="memory-list">
              <button className={`memory-item ${selected === null ? "on" : ""}`} onClick={() => pick(null)}>
                <Plus size={14} />{translate("memoryDialog.new_note")}{" "}</button>
              {(files ?? []).map((f) => (
                <button key={f.name} className={`memory-item ${selected === f.name ? "on" : ""}`} onClick={() => pick(f.name)}>
                  <span className="ellipsis">{f.name}</span>
                </button>
              ))}
            </div>
            <div className="memory-edit">
              <button className="btn ghost memory-back" onClick={() => setEditing(false)}><ArrowLeft size={16} />{translate("memoryDialog.files")}</button>
              <input placeholder={translate("memoryDialog.file_name_e_g_user_prefs")} value={name} onChange={(e) => setName(e.target.value.trim())} />
              <textarea value={content} placeholder={translate("memoryDialog.one_line_summary_details")} onChange={(e) => setContent(e.target.value)} />
              {error && <div className="warn-text small">{error}</div>}
              <div className="dialog-actions">
                {selected && (
                  <button
                    className="btn danger sm"
                    onClick={() => {
                      if (!confirm(translate("memoryDialog.delete_the_note", { selected }))) return;
                      send({ type: "deleteMemory", projectId: project.id, name: selected });
                      pick(null);
                    }}
                  >
                    <Trash2 size={14} />{translate("memoryDialog.delete")}{" "}</button>
                )}
                <div className="spacer" />
                <button className="btn primary sm" onClick={save} disabled={!name || !content.trim()}>{translate("mcp.save")}</button>
              </div>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
