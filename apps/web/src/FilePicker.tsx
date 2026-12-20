import {tr} from "./labels.ts";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown, Search } from "lucide-react";
import { fileGroup, isGalleryImage, siblingIndex, type FileGroup } from "./gallery.ts";
import { middleTruncate } from "./filePaths.ts";
import { dateLabel } from "./time.ts";
import { RetryImage } from "./RetryImage.tsx";
import { isHeic } from "./uploadImage.ts";
import type { ViewFile } from "./Outputs.tsx";

const chips=(): Array<[FileGroup | "all", string]> => [["all", tr("전체","All","すべて")], ["video", tr("영상","Video","動画")], ["image", tr("이미지","Images","画像")], ["doc", tr("문서","Documents","文書")],["other",tr("기타","Other","その他")]];

/** Matches the open picker. Viewer keys (arrows, Esc, player keys) belong to it while it is open. */
export const OPEN_PICKER = ".file-picker";

/** Files that match the chip and the words typed, in list order. */
export function pickFiles(files: readonly ViewFile[], chip: FileGroup | "all", query: string): Array<{ file: ViewFile; index: number }> {
  const q = query.trim().toLowerCase();
  return files.map((file, index) => ({ file, index })).filter(({ file }) =>
    (chip === "all" || fileGroup(file.name, file.mime) === chip) &&
    (!q || file.name.toLowerCase().includes(q) || (file.path ?? "").toLowerCase().includes(q)));
}

function Highlight({ text, query }: { text: string; query: string }): ReactNode {
  const q = query.trim().toLowerCase();
  const at = q ? text.toLowerCase().indexOf(q) : -1;
  if (at < 0) return text;
  return <>{text.slice(0, at)}<mark>{text.slice(at, at + q.length)}</mark>{text.slice(at + q.length)}</>;
}

/**
 * The ▾ beside a file's name: every file of the conversation, to search and jump to.
 * Esc and a press outside close it; ↑↓ and Enter pick from the keyboard.
 */
export function FilePicker({ file, icon, onPick }: { file: ViewFile; icon: (f: ViewFile) => ReactNode; onPick: (f: ViewFile) => void }) {
  const files = file.siblings ?? [];
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [chip, setChip] = useState<FileGroup | "all">("all");
  const [cursor, setCursor] = useState(-1);
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const current = siblingIndex(file);
  const rows = useMemo(() => pickFiles(files, chip, query), [files, chip, query]);
  const counts = useMemo(() => Object.fromEntries(chips().map(([k]) => [k, k === "all" ? files.length : files.filter((f) => fileGroup(f.name, f.mime) === k).length])), [files]);
  useEffect(() => {
    if (!open) return;
    setQuery(""); setChip("all"); setCursor(-1);
    requestAnimationFrame(() => list.current?.querySelector(".pick-row.current")?.scrollIntoView({ block: "nearest" }));
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [open]);
  useEffect(() => { list.current?.querySelector(".pick-row.cursor")?.scrollIntoView({ block: "nearest" }); }, [cursor]);
  const pick = (f: ViewFile) => { setOpen(false); onPick(f); };
  return (
    <div className="file-pick" ref={box}>
      <IconToggle open={open} onClick={() => setOpen(!open)} />
      {open && (
        <div className="file-picker" role="dialog" aria-label={tr("이 스레드의 파일","Thread files","スレッドのファイル")}>
          <label className="pick-search">
            <Search size={16} />
            <input autoFocus value={query} placeholder={tr("이 스레드의 파일 검색","Search thread files","ファイル検索")} aria-label={tr("이 스레드의 파일 검색","Search thread files","ファイル検索")}
              onChange={(e) => { setQuery(e.target.value); setCursor(-1); }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setOpen(false); }
                else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  setCursor((c) => Math.max(0, Math.min(rows.length - 1, c + (e.key === "ArrowDown" ? 1 : -1))));
                } else if (e.key === "Enter" && rows.length) { e.preventDefault(); pick(rows[Math.max(0, cursor)]!.file); }
              }} />
          </label>
          <div className="pick-chips" role="group" aria-label={tr("파일 종류","File types","種類")}>
            {chips().map(([k, label]) => counts[k] || k === "all" ? <button key={k} className={chip === k ? "on" : ""} aria-pressed={chip === k} onClick={() => { setChip(k); setCursor(-1); }}>{label} {counts[k]}</button> : null)}
          </div>
          <div className="pick-list" ref={list} role="listbox" aria-label={tr("파일 목록","File list","一覧")}>
            {rows.length ? rows.map(({ file: f, index }, n) => (
              <button key={`${index}:${f.url}`} role="option" aria-selected={index === current} title={f.where ? `${f.where}/${f.name}` : f.name}
                className={`pick-row ${index === current ? "current" : ""} ${n === cursor ? "cursor" : ""}`} onClick={() => pick(f)}>
                <span className="pick-thumb">{f.thumb && isGalleryImage(f.name, f.mime) && !isHeic({ name: f.name, type: f.mime }) ? <RetryImage src={f.thumb!} alt="" loading="lazy" /> : icon(f)}</span>
                <span className="pick-text">
                  <b><Highlight text={middleTruncate(f.name, 44)} query={query} /></b>
                  <small>{f.origin === "attachment" ? tr("첨부","Attachment","添付") : tr("결과물","Output","成果物")}{f.at ? ` · ${dateLabel(f.at)}` : ""}{f.where ? ` · ${f.where}` : ""}</small>
                </span>
                {index === current && <Check size={16} className="pick-check" />}
              </button>
            )) : <div className="pick-empty">{tr("검색 결과 없음","No matches","該当なし")} · {query}</div>}
          </div>
          <div className="pick-foot">{tr("대화 순서 · 최신본만","Conversation order · latest only","会話順 · 最新のみ")}</div>
        </div>
      )}
    </div>
  );
}

function IconToggle({ open, onClick }: { open: boolean; onClick: () => void }) {
  return <button className="icon-btn pick-toggle" aria-haspopup="dialog" aria-expanded={open} aria-label={tr("이 스레드의 파일 찾기","Find thread files","ファイルを探す")} title={tr("이 스레드의 파일 찾기","Find thread files","ファイルを探す")} onClick={onClick}><ChevronDown size={16} /></button>;
}
