import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { acceptComposerFiles, stagedComposerFiles } from "./composerFiles.ts";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { ArrowUp, Check, ChevronDown, FileText, GitBranchPlus, Paperclip, Square, X } from "lucide-react";
import type { ModelChoice, ModelOption, Project, Thread, Upload, SavedPrompt } from "../../../packages/core/src/types.ts";
import { INLINE_LIMIT, UPLOAD_LIMIT, type PageCommand } from "./useYouhaness.ts";
import { formatBytes } from "./fileCache.ts";
import { useDraft } from "./drafts.ts";
import type { SharedDraft } from "./share.ts";
import { makeThumbnail } from "./thumbnail.ts";
import { isHeic, preparePhoto } from "./uploadImage.ts";
import { checkUploadSizes } from "../../../packages/core/src/files.ts";
import { mimeOf } from "../../../packages/core/src/mime.ts";
import { PromptPicker } from "./SavedPrompts.tsx";
import { QueuedInputs } from "./QueuedInputs.tsx";
import { insertPrompt, opensPromptPicker } from "./workspaceLogic.ts";

interface Pending extends Upload {
  id: string;
  size: number;
  /** Object URL for image previews. */
  preview: string | null;
  /** A large file: it goes up in pieces before the message, so it is not read here. */
  file?: File;
}

const nameOf = (file: File) => file.name || `붙여넣은 이미지.${(file.type.split("/")[1] ?? "png").replace("jpeg", "jpg")}`;

async function readFile(file: File, inlineRoom: number): Promise<Pending> {
  file = await preparePhoto(file);
  if (!file.type) file = new File([file], file.name, { type: mimeOf(file.name), lastModified: file.lastModified });
  const thumbnail = makeThumbnail(file);
  if (file.size > inlineRoom) {
    return { id: crypto.randomUUID(), name: nameOf(file), mime: file.type || "application/octet-stream", size: file.size, data: "", thumb: await thumbnail, preview: file.type.startsWith("image/") && !isHeic(file) ? URL.createObjectURL(file) : null, file };
  }
  const pending = await new Promise<Pending>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const url = String(r.result);
      resolve({
        id: crypto.randomUUID(),
        name: nameOf(file),
        mime: file.type || "application/octet-stream",
        size: file.size,
        data: url.slice(url.indexOf(",") + 1),
        preview: file.type.startsWith("image/") && !isHeic(file) ? URL.createObjectURL(file) : null,
      });
    };
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
  return { ...pending, thumb: await thumbnail };
}

type Send = (cmd: PageCommand) => void;

export function Composer({ thread, project, models, codexDefaults, send, placeholder, context, shared, onShared, savedPrompts = [], online = true }: {
  savedPrompts?: SavedPrompt[];
  online?: boolean;
  thread: Thread;
  project: Project;
  models: ModelOption[];
  codexDefaults: ModelChoice | undefined;
  send: Send;
  placeholder?: string;
  /** Added before what the person types, e.g. which file they are looking at. */
  context?: string;
  shared?: SharedDraft;
  onShared?: (id: string) => void;
}) {
  // The main composer keeps its draft per thread; one beside a file is just for that file.
  const [draft, setDraft] = useDraft(context ? null : thread.id);
  const [files, setFiles] = useState<Pending[]>([]);
  const currentFiles = useRef(files);
  currentFiles.current = files;
  const [adding, setAdding] = useState(false);
  const imports = useRef(Promise.resolve());
  const [dragging, setDragging] = useState(false);
  const [tooBig, setTooBig] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [promptsOpen, setPromptsOpen] = useState(false);
  const insertion = useRef({ start: 0, end: 0, slash: false });
  const showPrompts = (slash = false) => {
    insertion.current = { start: slash ? 0 : box.current?.selectionStart ?? draft.length, end: slash ? 1 : box.current?.selectionEnd ?? draft.length, slash };
    setPromptsOpen(true);
  };
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const importing = useRef<string | null>(null);
  const latestDraft = useRef(draft);
  latestDraft.current = draft;
  const [shareFailed, setShareFailed] = useState(false);

  const importFiles = async (list: File[]) => {
    const all = [...list];
    const big = all.filter((f) => f.size > UPLOAD_LIMIT);
    setTooBig(big.length ? `${big.map((f) => f.name).join(", ")}: ${formatBytes(UPLOAD_LIMIT)}보다 커서 뺐습니다.` : null);
    const allowed = all.filter((f) => f.size <= UPLOAD_LIMIT);
    try { checkUploadSizes([...currentFiles.current.map((f) => f.size), ...allowed.map((f) => f.size)]); }
    catch (err) { setTooBig((err as Error).message); return false; }
    const read: Pending[] = [];
    // Decode one photo at a time: a camera image can occupy tens of MB as pixels.
    let room = Math.max(0, INLINE_LIMIT - currentFiles.current.filter((f) => !f.file).reduce((n, f) => n + f.size, 0));
    for (const f of allowed) {
      const pending = await readFile(f, room);
      if (!pending.file) room -= pending.size;
      read.push(pending);
    }
    if (!mounted.current) {
      for (const file of read) if (file.preview) URL.revokeObjectURL(file.preview);
      return false;
    }
    const next = [...currentFiles.current, ...read];
    try { checkUploadSizes(next.map((p) => p.size)); }
    catch (err) {
      for (const p of read) if (p.preview) URL.revokeObjectURL(p.preview);
      setTooBig((err as Error).message);
      return false;
    }
    currentFiles.current = next;
    setFiles(next);
    return true;
  };
  const addFiles = (list: FileList | File[]) => {
    const files = [...list];
    setAdding(true);
    const next = imports.current.then(() => importFiles(files)).catch((err) => {
      if (mounted.current) setTooBig(err instanceof Error ? err.message : String(err));
      return false;
    });
    const done = next.then(() => {});
    imports.current = done;
    void done.then(() => { if (imports.current === done && mounted.current) setAdding(false); });
    return next;
  };
  const remove = (id: string) => {
    const removed = currentFiles.current.find((f) => f.id === id);
    if (removed?.preview) URL.revokeObjectURL(removed.preview);
    currentFiles.current = currentFiles.current.filter((f) => f.id !== id);
    setFiles(currentFiles.current);
  };
  const busy = thread.activeTurnId !== null;
  const isCoord = thread.kind === "coordinator";
  const importShare = async () => {
    if (!shared || context || importing.current === shared.id) return;
    importing.current = shared.id;
    setShareFailed(false);
    try {
      if (!await addFiles(shared.files)) return;
      const text = [latestDraft.current, shared.title, shared.text].filter(Boolean).join("\n\n");
      setDraft(text);
      box.current?.focus();
      onShared?.(shared.id);
    } catch {
      importing.current = null;
      setShareFailed(true);
    }
  };
  useEffect(() => { void importShare(); }, [shared?.id]);

  useEffect(() => {
    if (context) return;
    let importing = false;
    const receive = () => {
      const staged = stagedComposerFiles(thread.id);
      if (!staged || importing) return;
      importing = true;
      void addFiles(staged).then((ok) => {
        if (ok) { acceptComposerFiles(thread.id, staged); box.current?.focus(); }
      }).finally(() => { importing = false; });
    };
    receive(); window.addEventListener("youhaness:compose-files", receive);
    return () => window.removeEventListener("youhaness:compose-files", receive);
  }, [thread.id, context]);

  useEffect(() => {
    if (context) return;
    const focus = (e: Event) => {
      if ((e as CustomEvent<string>).detail !== thread.id || !box.current) return;
      box.current.focus();
      box.current.setSelectionRange(box.current.value.length, box.current.value.length);
    };
    window.addEventListener("youhaness:focus-composer", focus);
    return () => window.removeEventListener("youhaness:focus-composer", focus);
  }, [thread.id, context]);

  // Grow with the text, up to the CSS max-height.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [draft]);

  const ready = !adding && (!!draft.trim() || files.length > 0);
  const submit = (asThread = false) => {
    if (!ready) return;
    const typed = draft.trim() || (files.length === 1 ? "첨부한 파일을 봐 주세요." : "첨부한 파일들을 봐 주세요.");
    const text = context ? `${context}\n${typed}` : typed;
    const uploads = files.filter((f) => !f.file).map(({ name, mime, data, thumb }) => ({ name, mime, data, thumb }));
    const big = files.flatMap((f) => (f.file ? [{ file: f.file, thumb: f.thumb }] : []));
    send(asThread ? { type: "spawnThread", projectId: project.id, text, uploads, files: big } : { type: "send", threadId: thread.id, text, uploads, files: big });
    for (const f of files) if (f.preview) URL.revokeObjectURL(f.preview);
    setDraft("");
    setFiles([]);
    currentFiles.current = [];
    setTooBig(null);
  };

  return (
    <div className="composer-wrap">
      {!context && <QueuedInputs thread={thread} online={online} send={send} />}
      <div className="composer-anchor">
      {promptsOpen && <PromptPicker open onOpenChange={(v) => { setPromptsOpen(v); if (!v) requestAnimationFrame(() => box.current?.focus()); }} prompts={savedPrompts} projectId={project.id} onPick={(body) => {
        const { text, cursor } = insertPrompt(draft, body, insertion.current.start, insertion.current.end);
        setDraft(text);
        requestAnimationFrame(() => { box.current?.focus(); box.current?.setSelectionRange(cursor, cursor); });
      }} />}
      <div
        className={`composer ${busy ? "busy" : ""} ${dragging ? "dragging" : ""}`}
        onDragOver={(e) => {
          if (![...e.dataTransfer.types].includes("Files")) return;
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          if (!e.dataTransfer.files.length) return;
          e.preventDefault();
          setDragging(false);
          void addFiles(e.dataTransfer.files);
        }}
      >
        {busy && (
          <div className="composer-note">
            <span className="spinner" /> 작업이 끝나면 보냅니다.
          </div>
        )}
        {files.length > 0 && (
          <div className="attach-row">
            {files.map((f) => (
              <div key={f.id} className={`attach-chip ${f.preview ? "image-attachment" : ""}`} title={`${f.name} (${formatBytes(f.size)})`}>
                {f.preview ? <img src={f.preview} alt="" /> : <FileText size={16} />}
                {!f.preview && <span className="ellipsis">{f.name}</span>}
                <button onClick={() => remove(f.id)} aria-label="빼기"><X size={12} /></button>
              </div>
            ))}
          </div>
        )}
        {tooBig && <div className="composer-note warn-text">{tooBig}</div>}
        {adding && <div className="composer-note"><span className="spinner" /> 첨부 파일을 준비하는 중…</div>}
        {shareFailed && <button className="btn sm" onClick={() => void importShare()}>공유한 파일 다시 불러오기</button>}
        <textarea
          ref={box}
          rows={1}
          value={draft}
          placeholder={placeholder ?? (isCoord ? "무엇을 할까요? 코디네이터가 스레드로 나눠 진행합니다" : "이 스레드에 직접 지시하기")}
          onChange={(e) => { if (opensPromptPicker(draft, e.target.value, savedPrompts, project.id)) showPrompts(true); setDraft(e.target.value); }}
          onPaste={(e) => {
            const pasted = [...e.clipboardData.files];
            if (!pasted.length) return;
            e.preventDefault();
            void addFiles(pasted);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              // Ctrl/Cmd+Enter in the project chat skips the coordinator and starts a thread.
              submit(isCoord && (e.ctrlKey || e.metaKey));
            }
          }}
        />
        <div className="composer-bar">
          <input ref={picker} type="file" multiple hidden onChange={(e) => (e.target.files && void addFiles(e.target.files), (e.target.value = ""))} />
          <button className="icon-btn" onClick={() => picker.current?.click()} title="파일 첨부 (이미지는 붙여넣기·끌어다 놓기도 됩니다)">
            <Paperclip size={16} />
          </button>
          <button className="icon-btn" aria-label="저장한 프롬프트" title="저장한 프롬프트" onClick={() => showPrompts()}><FileText size={16} /></button>
          <ModelMenu models={models} thread={thread} fallback={fallbackFor(thread, project, codexDefaults)} send={send} />
          <div className="spacer" />
          {isCoord && (
            <button className="btn ghost sm" onClick={() => submit(true)} disabled={!ready} title="코디네이터를 거치지 않고 바로 스레드를 만듭니다 (Ctrl+Enter)">
              <GitBranchPlus size={14} /> <span className="btn-label">새 스레드로</span>
            </button>
          )}
          {busy && (
            <button className="round-btn stop" onClick={() => send({ type: "interrupt", threadId: thread.id })} title="중지">
              <Square size={12} fill="currentColor" />
            </button>
          )}
          <button className="round-btn send" onClick={() => submit()} disabled={!ready} title="보내기 (Enter)">
            <ArrowUp size={16} />
          </button>
        </div>
      </div>
      </div>
    </div>
  );
}

/** What a thread runs with when it has no choice of its own: the project's default, else Codex's config. */
export interface ModelFallback {
  model: string | null;
  effort: string | null;
  source: string;
}

export function fallbackFor(thread: Thread, project: Project, codex: ModelChoice | undefined): ModelFallback {
  const pd = project.defaults?.[thread.kind === "coordinator" ? "coordinator" : "thread"];
  return {
    model: pd?.model ?? codex?.model ?? null,
    effort: pd?.effort ?? codex?.effort ?? null,
    source: pd?.model || pd?.effort ? "프로젝트 기본값" : "Codex 설정",
  };
}

function ModelMenu({ models, thread, fallback, send }: { models: ModelOption[]; thread: Thread; fallback: ModelFallback; send: Send }) {
  if (!models.length) return null;
  const current = models.find((m) => m.id === thread.model) ?? null;
  const base = models.find((m) => m.id === fallback.model) ?? models.find((m) => m.isDefault) ?? models[0]!;
  const shown = current ?? base;
  const effort = thread.effort ?? null;
  const set = (model: string | null, effort: string | null) => send({ type: "setThreadModel", threadId: thread.id, model, effort });

  return (
    <>
      <Dropdown.Root>
        <Dropdown.Trigger asChild>
          <button className="btn ghost sm model-trigger" title="이 스레드의 다음 턴부터 쓸 모델">
            <span>{shown.displayName}</span>
            <ChevronDown size={13} />
          </button>
        </Dropdown.Trigger>
        <Dropdown.Portal>
          <Dropdown.Content className="menu" side="top" align="start" sideOffset={6}>
            <Dropdown.Label className="menu-label">모델</Dropdown.Label>
            <Dropdown.Item className="menu-item" onSelect={() => set(null, effort)}>
              <span className="menu-check">{!current && <Check size={14} />}</span>
              <div>
                <div>기본 모델</div>
                <div className="menu-desc">{fallback.source}: {base.displayName}</div>
              </div>
            </Dropdown.Item>
            {models.map((m) => (
              <Dropdown.Item key={m.id} className="menu-item" onSelect={() => set(m.id, m.efforts.includes(effort ?? "") ? effort : null)}>
                <span className="menu-check">{current?.id === m.id && <Check size={14} />}</span>
                <div>
                  <div>{m.displayName}</div>
                  {m.description && <div className="menu-desc">{m.description}</div>}
                </div>
              </Dropdown.Item>
            ))}
          </Dropdown.Content>
        </Dropdown.Portal>
      </Dropdown.Root>
      {shown.efforts.length > 0 && (
        <Dropdown.Root>
          <Dropdown.Trigger asChild>
            <button className="btn ghost sm model-trigger" title="이 스레드의 다음 턴부터 쓸 추론 강도">
              <span>{effort ?? `기본${fallback.effort ? ` (${fallback.effort})` : ""}`}</span>
              <ChevronDown size={13} />
            </button>
          </Dropdown.Trigger>
          <Dropdown.Portal>
            <Dropdown.Content className="menu" side="top" align="start" sideOffset={6}>
              <Dropdown.Label className="menu-label">추론 강도</Dropdown.Label>
              <Dropdown.Item className="menu-item" onSelect={() => set(thread.model ?? null, null)}>
                <span className="menu-check">{!effort && <Check size={14} />}</span>
                <div>
                  <div>기본</div>
                  <div className="menu-desc">{fallback.source}: {fallback.effort ?? "모델 기본값"}</div>
                </div>
              </Dropdown.Item>
              {shown.efforts.map((e) => (
                <Dropdown.Item key={e} className="menu-item" onSelect={() => set(thread.model ?? null, e)}>
                  <span className="menu-check">{effort === e && <Check size={14} />}</span>
                  <div>{e}</div>
                </Dropdown.Item>
              ))}
            </Dropdown.Content>
          </Dropdown.Portal>
        </Dropdown.Root>
      )}
    </>
  );
}
