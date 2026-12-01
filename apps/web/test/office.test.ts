import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import JSZip from "jszip";
import { DOMParser } from "@xmldom/xmldom";
import { officeHtml, officeKind, UNSUPPORTED_SHEET } from "../src/office.ts";
import { readSpreadsheet } from "../src/spreadsheet.ts";

// The production parser is the browser's DOMParser. Use the XML parser already pulled
// in by mammoth for Node tests of the same generated workbook bytes.
Object.defineProperty(globalThis, "DOMParser", { configurable: true, value: DOMParser });

async function workbook(options: { date1904?: boolean; extraCells?: string } = {}) {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>');
  zip.file("_rels/.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>');
  zip.file("xl/workbook.xml", `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><workbookPr date1904="${options.date1904 ? 1 : 0}"/><sheets><sheet name="요약 &amp; 표" sheetId="1" r:id="rId1"/><sheet name="두 번째" sheetId="2" r:id="rId2"/></sheets></workbook>`);
  zip.file("xl/_rels/workbook.xml.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/sheet2.xml"/></Relationships>');
  zip.file("xl/sharedStrings.xml", '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>&lt;script&gt;악성&lt;/script&gt;</t></si><si><r><t>공유</t></r><r><t>문자열</t></r></si></sst>');
  zip.file("xl/styles.xml", '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd hh:mm:ss"/></numFmts><cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/></cellXfs></styleSheet>');
  zip.file("xl/worksheets/sheet1.xml", `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><f>SUM(1,2)</f><v>3</v></c><c r="C1" s="1"><v>45292</v></c><c r="D1" s="2"><v>45292.5</v></c></row><row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2" t="b"><v>1</v></c><c r="D2" t="inlineStr"><is><t>인라인</t></is></c><c r="E2"><f>NOW()</f></c></row>${options.extraCells ?? ""}</sheetData></worksheet>`);
  zip.file("xl/worksheets/sheet2.xml", '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>다음 시트</t></is></c></row></sheetData></worksheet>');
  return zip.generateAsync({ type: "arraybuffer" });
}

test("generated XLSX previews preserve sheets, cached values, dates, rich text and empty cells", async () => {
  const sheets = await readSpreadsheet(await workbook());
  assert.deepEqual(sheets.map((s) => s.name), ["요약 & 표", "두 번째"]);
  assert.deepEqual(sheets[0]!.rows, [
    ["<script>악성</script>", "3", "2024-01-01", "2024-01-01 12:00:00", ""],
    ["공유문자열", "TRUE", "", "인라인", ""],
  ]);
  assert.deepEqual(sheets[1]!.rows, [["다음 시트"]]);
});

test("XLSX preview has script-free sheet tabs, escaped content, and bounded rows/columns", async () => {
  const data = await workbook({ extraCells: '<row r="1000"><c r="AX1000"><v>123</v></c><c r="AY1000" t="inlineStr"><is><t>HIDDEN_COLUMN</t></is></c></row><row r="1001"><c r="A1001" t="inlineStr"><is><t>HIDDEN_ROW</t></is></c></row>' });
  const sheets = await readSpreadsheet(data);
  assert.equal(sheets[0]!.rows.length, 1000);
  assert.equal(sheets[0]!.rows[999]!.length, 50);
  assert.equal(sheets[0]!.rows[999]![49], "123");
  const html = await officeHtml("xlsx", data);
  assert.match(html, /type=radio name=sheet id=sheet-0 checked/);
  assert.match(html, /for=sheet-1>두 번째/);
  assert.match(html, /&lt;script&gt;악성&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script|SUM\(1,2\)|HIDDEN_COLUMN|HIDDEN_ROW/);
});

test("XLSX handles the 1904 date system and does not read external relationships or DTDs", async () => {
  const sheets = await readSpreadsheet(await workbook({ date1904: true }));
  assert.equal(sheets[0]!.rows[0]![2], "2028-01-02");
  const zip = await JSZip.loadAsync(await workbook());
  zip.file("xl/_rels/workbook.xml.rels", '<Relationships><Relationship Id="rId1" TargetMode="External" Target="https://example.com/book.xml"/></Relationships>');
  assert.deepEqual(await readSpreadsheet(await zip.generateAsync({ type: "arraybuffer" })), []);
  zip.file("xl/workbook.xml", '<!DOCTYPE workbook [<!ENTITY x SYSTEM "file:///etc/passwd">]><workbook>&x;</workbook>');
  const dtd = await zip.generateAsync({ type: "arraybuffer" });
  await assert.rejects(() => readSpreadsheet(dtd), /이 문서는 미리 볼 수 없습니다/);
});

test("legacy XLS and ODS offer a short Korean download message; XLSX/XLSM remain previewable", async () => {
  assert.equal(officeKind("xls"), "unsupported-sheet");
  assert.equal(officeKind("ods"), "unsupported-sheet");
  assert.equal(officeKind("xlsx"), "xlsx");
  assert.equal(officeKind("xlsm"), "xlsx");
  await assert.rejects(() => officeHtml("unsupported-sheet", new ArrayBuffer(0)), { message: UNSUPPORTED_SHEET });
});

test("DOCX browser conversion still renders a generated Word paragraph", async () => {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file("_rels/.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file("word/document.xml", '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>문서 미리보기 &amp; 확인</w:t></w:r></w:p></w:body></w:document>');
  // Match Vite's browser resolution rather than mammoth's Node filesystem entry point.
  const hook = registerHooks({ resolve(specifier, context, next) {
    return next(specifier === "mammoth" ? import.meta.resolve("mammoth/mammoth.browser.js") : specifier, context);
  } });
  try {
    const html = await officeHtml("docx", await zip.generateAsync({ type: "arraybuffer" }));
    assert.match(html, /<p>문서 미리보기 &amp; 확인<\/p>/);
  } finally { hook.deregister(); }
});

// Workbooks written by other programs (openpyxl, and the same book re-saved by LibreOffice):
// the generated workbook above only proves the reader agrees with itself.
for (const [file, total] of [["from-openpyxl.xlsx", ""], ["from-libreoffice.xlsx", "3601.5"]] as const) {
  test(`XLSX preview reads a workbook written by another program: ${file}`, async () => {
    const { readFileSync } = await import("node:fs");
    const bytes = readFileSync(new URL(`./fixtures/${file}`, import.meta.url));
    const sheets = await readSpreadsheet(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    assert.deepEqual(sheets.map((s) => s.name), ["매출 요약", "Sheet <2>"]);
    assert.deepEqual(sheets[0]!.rows, [
      ["품목", "수량", "단가", "합계", "날짜", "시각", "비율", "참"],
      ["사과 & 배 <b>", "3", "1200.5", total, "2026-11-16", "2026-11-16 09:30:00", "15%", "TRUE"],
      ["귤", "", "0.3", "", "14:05:00", "", "", "FALSE"],
      ["", "", "", "", "", "", "", ""],
      ["병합된 칸", "", "", "", "", "", "", ""],
    ]);
    assert.deepEqual(sheets[1]!.rows, [["", "", ""], ["", "", ""], ["", "", "떨어진 칸"]]);
  });
}
