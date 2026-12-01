import { t as translate } from "./i18n/index.ts";
/** Read-only XLSX preview using the existing JSZip dependency and the browser's XML parser.
 * No formulas, macros, links or external relationships are executed. */
export const SHEET_ROWS = 1000;
export const SHEET_COLUMNS = 50;

export interface PreviewSheet { name: string; rows: string[][] }

const elements = (node: Document | Element, name: string) => Array.from(node.getElementsByTagNameNS("*", name));
const text = (node: Element, name: string) => elements(node, name).map((e) => e.textContent ?? "").join("");

function xml(source: string): Document {
  if (/<!DOCTYPE/i.test(source)) throw new Error(translate("spreadsheet.this_document_cant_be_previewed_download_it"));
  const doc = new DOMParser().parseFromString(source, "application/xml");
  if (elements(doc, "parsererror").length) throw new Error(translate("spreadsheet.the_document_format_is_invalid"));
  return doc;
}

function columnIndex(ref: string): number {
  let n = 0;
  for (const c of ref) {
    n = n * 26 + c.charCodeAt(0) - 64;
    if (n > SHEET_COLUMNS) return n;
  }
  return n;
}

function isDateFormat(id: number, custom: string | undefined): boolean {
  if ((id >= 14 && id <= 22) || (id >= 27 && id <= 36) || (id >= 45 && id <= 47) || (id >= 50 && id <= 58)) return true;
  // Ignore quoted text, escaped characters, colours and conditions.
  return !!custom && /[ymdhs]/i.test(custom.replace(/"[^"]*"|\\.|\[[^\]]*\]/g, ""));
}

function excelDate(value: string, date1904: boolean): string {
  const serial = Number(value);
  if (!Number.isFinite(serial)) return value;
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1900, 0, 1);
  const days = date1904 ? serial : serial - (serial < 60 ? 1 : 2);
  const date = new Date(epoch + Math.round(days * 86400_000));
  if (!Number.isFinite(date.getTime())) return value;
  const iso = date.toISOString();
  // A serial below 1 is a time of day with no date.
  if (serial >= 0 && serial < 1) return iso.slice(11, 19);
  return iso.slice(11, 19) === "00:00:00" ? iso.slice(0, 10) : iso.slice(0, 19).replace("T", " ");
}

/** Binary noise such as 0.30000000000000004 is shown as Excel shows it: 15 significant digits. */
function plainNumber(value: string): string {
  const n = Number(value);
  return Number.isFinite(n) && /^-?\d*\.\d{12,}/.test(value) ? String(Number(n.toPrecision(15))) : value;
}

function percent(value: string): string {
  const n = Number(value);
  return Number.isFinite(n) ? `${Number((n * 100).toPrecision(15))}%` : value;
}

export async function readSpreadsheet(data: ArrayBuffer): Promise<PreviewSheet[]> {
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(data);
  const readXml = async (path: string) => {
    const file = zip.file(path);
    if (!file) throw new Error(translate("spreadsheet.the_document_format_is_invalid"));
    return xml(await file.async("string"));
  };
  const book = await readXml("xl/workbook.xml");
  const relations = await readXml("xl/_rels/workbook.xml.rels");
  const targets = new Map(elements(relations, "Relationship")
    .filter((r) => r.getAttribute("TargetMode") !== "External")
    .map((r) => [r.getAttribute("Id"), r.getAttribute("Target") ?? ""]));
  const props = elements(book, "workbookPr")[0];
  const date1904 = /^(1|true)$/.test(props?.getAttribute("date1904") ?? "");
  const strings = zip.file("xl/sharedStrings.xml")
    ? elements(await readXml("xl/sharedStrings.xml"), "si").map((si) =>
      // Phonetic guides (rPh) repeat the text in another script; Excel does not show them in the cell.
      elements(si, "t").filter((t) => (t.parentNode as Element | null)?.localName !== "rPh").map((t) => t.textContent ?? "").join("")) : [];
  let dateStyles: boolean[] = [];
  let percentStyles: boolean[] = [];
  if (zip.file("xl/styles.xml")) {
    const styles = await readXml("xl/styles.xml");
    const formats = new Map(elements(styles, "numFmt").map((f) => [Number(f.getAttribute("numFmtId")), f.getAttribute("formatCode") ?? ""]));
    const xfs = elements(styles, "cellXfs")[0];
    dateStyles = xfs ? elements(xfs, "xf").map((f) => {
      const id = Number(f.getAttribute("numFmtId"));
      return isDateFormat(id, formats.get(id));
    }) : [];
    percentStyles = xfs ? elements(xfs, "xf").map((f) => {
      const id = Number(f.getAttribute("numFmtId"));
      return id === 9 || id === 10 || /%/.test((formats.get(id) ?? "").replace(/"[^"]*"|\\./g, ""));
    }) : [];
  }
  const sheets: PreviewSheet[] = [];
  for (const sheet of elements(book, "sheet")) {
    const id = sheet.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id") ?? sheet.getAttribute("r:id");
    const target = targets.get(id);
    if (!target) continue;
    const path: string[] = target.startsWith("/") ? [] : ["xl"];
    for (const part of target.split("/")) {
      if (part === "..") path.pop();
      else if (part && part !== ".") path.push(part);
    }
    if (!path.join("/").startsWith("xl/")) continue;
    const doc = await readXml(path.join("/"));
    const cells = new Map<number, Map<number, string>>();
    let maxRow = 0;
    let maxColumn = 0;
    for (const cell of elements(doc, "c")) {
      const ref = /^([A-Z]+)([1-9]\d*)$/.exec(cell.getAttribute("r") ?? "");
      if (!ref) continue;
      const row = Number(ref[2]);
      const column = columnIndex(ref[1]!);
      if (row > SHEET_ROWS || column > SHEET_COLUMNS) continue;
      const type = cell.getAttribute("t");
      const cached = text(cell, "v");
      let value = type === "inlineStr" ? text(cell, "t") : cached;
      if (type === "s") value = strings[Number(cached)] ?? "";
      else if (type === "b") value = cached === "1" ? "TRUE" : "FALSE";
      else if ((!type || type === "n") && cached) {
        const style = Number(cell.getAttribute("s") ?? 0);
        value = dateStyles[style] ? excelDate(cached, date1904) : percentStyles[style] ? percent(cached) : plainNumber(cached);
      }
      if (!cells.has(row)) cells.set(row, new Map());
      cells.get(row)!.set(column, value);
      maxRow = Math.max(maxRow, row);
      maxColumn = Math.max(maxColumn, column);
    }
    sheets.push({ name: sheet.getAttribute("name") ?? translate("spreadsheet.sheet"), rows: Array.from({ length: maxRow }, (_, r) =>
      Array.from({ length: maxColumn }, (_, c) => cells.get(r + 1)?.get(c + 1) ?? "")) });
  }
  return sheets;
}
