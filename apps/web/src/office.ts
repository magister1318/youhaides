/**
 * Previews of Office files, as a page to show in a sandboxed frame. The libraries load only
 * when one is opened: Word through mammoth, XLSX through JSZip/XML, PowerPoint as each slide's
 * text (its XML read with JSZip).
 */
export type OfficeKind = "docx" | "xlsx" | "pptx" | "unsupported-sheet";

export function officeKind(ext: string): OfficeKind | null {
  if (ext === "docx") return "docx";
  if (ext === "xlsx" || ext === "xlsm") return "xlsx";
  if (ext === "xls" || ext === "ods") return "unsupported-sheet";
  if (ext === "pptx") return "pptx";
  return null;
}

export const UNSUPPORTED_SHEET = "이 스프레드시트 형식은 미리 볼 수 없습니다. 내려받아 여세요.";

export async function officeHtml(kind: OfficeKind, data: ArrayBuffer): Promise<string> {
  if (kind === "unsupported-sheet") throw new Error(UNSUPPORTED_SHEET);
  if (kind === "docx") {
    const mammoth = await import("mammoth");
    const { value } = await mammoth.convertToHtml({ arrayBuffer: data });
    return page(value || "<p class=empty>내용이 없는 문서입니다.</p>");
  }
  if (kind === "xlsx") {
    const { readSpreadsheet, SHEET_ROWS, SHEET_COLUMNS } = await import("./spreadsheet.ts");
    const book = await readSpreadsheet(data);
    const sheets = book.map(({ name, rows }, i) => {
      const html = rows.map((row) => `<tr>${row.map((cell) => `<td>${esc(cell)}</td>`).join("")}</tr>`).join("");
      return `<input class=sheet-toggle type=radio name=sheet id=sheet-${i}${i === 0 ? " checked" : ""}><label for=sheet-${i}>${esc(name)}</label><section class=sheet-panel><h2>${esc(name)}</h2><table>${html}</table></section>`;
    });
    return page(`<div class=sheets>${sheets.join("")}</div><p class=empty>시트마다 처음 ${SHEET_ROWS}줄, ${SHEET_COLUMNS}열까지 보여 줍니다. 수식은 저장된 값을 보여 줍니다.</p>`);
  }
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(data);
  const slides = Object.keys(zip.files)
    .map((p) => /^ppt\/slides\/slide(\d+)\.xml$/.exec(p))
    .filter((m): m is RegExpExecArray => !!m)
    .sort((a, b) => Number(a[1]) - Number(b[1]));
  const parts: string[] = [];
  for (const m of slides) {
    const xml = await zip.file(m[0])!.async("string");
    // Each <a:p> is a paragraph; its <a:t> runs are the text.
    const paras = [...xml.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)]
      .map((p) => [...p[1]!.matchAll(/<a:t\b[^>]*>([^<]*)<\/a:t>/g)].map((t) => unxml(t[1]!)).join(""))
      .filter((t) => t.trim());
    const [title, ...rest] = paras;
    parts.push(`<section class=slide><div class=no>${m[1]}</div><h2>${esc(title ?? "")}</h2>${rest.map((t) => `<p>${esc(t)}</p>`).join("")}</section>`);
  }
  return page(parts.join("") || "<p class=empty>슬라이드가 없습니다.</p>", "슬라이드의 글자만 보여 줍니다. 그림과 배치는 내려받아 PowerPoint에서 보세요.");
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const unxml = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

function page(body: string, note?: string): string {
  return `<!doctype html><meta charset=utf-8><style>
body { font: 15px/1.6 "Pretendard", system-ui, sans-serif; color: #1d2421; margin: 0; padding: 28px 32px 48px; max-width: 820px; margin: 0 auto; }
img { max-width: 100%; }
table { border-collapse: collapse; font-size: 13px; margin: 8px 0 24px; }
td, th { border: 1px solid #dde3e0; padding: 4px 8px; white-space: nowrap; }
h2 { font-size: 15px; margin: 18px 0 8px; }
.slide { border: 1px solid #dde3e0; border-radius: 10px; padding: 14px 18px; margin: 0 0 14px; position: relative; }
.slide h2 { margin: 0 0 6px; padding-right: 40px; }
.slide p { margin: 2px 0; }
.no { position: absolute; top: 12px; right: 14px; color: #7b8682; font-size: 12px; }
.empty, .note { color: #7b8682; font-size: 13px; }
.sheets { display: flex; flex-wrap: wrap; gap: 4px; }
.sheet-toggle { position: absolute; opacity: 0; width: 1px; height: 1px; }
.sheets > label { padding: 5px 12px; border: 1px solid #dde3e0; border-radius: 6px; cursor: pointer; }
.sheet-toggle:checked + label { background: #e0f3ec; }
.sheet-toggle:focus-visible + label { outline: 2px solid #0f8f75; }
.sheet-panel { display: none; flex: 0 0 100%; order: 1; overflow-x: auto; }
.sheet-toggle:checked + label + .sheet-panel { display: block; }
</style>${note ? `<p class=note>${esc(note)}</p>` : ""}${body}`;
}
