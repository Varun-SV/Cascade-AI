/**
 * A small `.xlsx` writer: worksheets of text and numbers, nothing else.
 *
 * Cascade used SheetJS (`xlsx` 0.18.5) to write workbooks from CSV. Its
 * advisories (prototype pollution, ReDoS) are in its reader, which Cascade
 * never ran on untrusted files, but npm has no fixed release, so `npm audit`
 * reported it as high on every install. The one alternative on npm, exceljs,
 * brought two high advisories of its own. What Cascade writes is this
 * small: a workbook of plain sheets, each a grid of strings and numbers. So
 * it writes the parts itself, with jszip, which it already depends on.
 *
 * The output is a standard SpreadsheetML package: strings as inline strings,
 * numbers as numbers, no styles, formulas, merged cells or charts. Excel,
 * LibreOffice, Numbers and Google Sheets open it.
 */
import JSZip from 'jszip';

export type XlsxCell = string | number;

export interface XlsxSheet {
  name: string;
  rows: XlsxCell[][];
}

/** Excel's own limits: a sheet name, rows and columns per sheet, and a cell's text. */
const MAX_SHEET_NAME = 31;
const MAX_ROWS = 1_048_576;
const MAX_COLS = 16_384;
const MAX_CELL_CHARS = 32_767;

/** Column letters for a 0-based index: 0 → A, 25 → Z, 26 → AA. */
export function columnName(index: number): string {
  let n = index + 1;
  let name = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    name = String.fromCharCode(65 + rem) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

/**
 * Text as XML character data: the five specials escaped, and the control
 * characters XML 1.0 does not allow at all (they make Excel refuse the file)
 * taken out. Tab, newline and carriage return stay.
 */
function xmlText(text: string): string {
  return text
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** A sheet name Excel takes: no : \ / ? * [ ], not empty, at most 31 characters, and unique. */
function sheetNames(sheets: readonly XlsxSheet[]): string[] {
  const used = new Set<string>();
  return sheets.map((s, i) => {
    const base = (s.name.replace(/[:\\/?*[\]]/g, ' ').trim() || `Sheet${i + 1}`).slice(0, MAX_SHEET_NAME);
    let name = base;
    let n = 2;
    while (used.has(name.toLowerCase())) name = `${base.slice(0, MAX_SHEET_NAME - String(n).length - 1)} ${n++}`;
    used.add(name.toLowerCase());
    return name;
  });
}

function cellXml(ref: string, value: XlsxCell): string {
  if (typeof value === 'number') {
    // NaN and Infinity have no place in a cell; they would make the file invalid.
    return Number.isFinite(value) ? `<c r="${ref}"><v>${value}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${xmlText(String(value))}</t></is></c>`;
  }
  if (value === '') return '';
  const text = xmlText(value.slice(0, MAX_CELL_CHARS));
  // xml:space keeps leading and trailing spaces, which Excel otherwise drops.
  return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${text}</t></is></c>`;
}

function sheetXml(rows: readonly XlsxCell[][]): string {
  const body: string[] = [];
  rows.slice(0, MAX_ROWS).forEach((row, r) => {
    const cells = row.slice(0, MAX_COLS).map((v, c) => cellXml(`${columnName(c)}${r + 1}`, v)).join('');
    if (cells) body.push(`<row r="${r + 1}">${cells}</row>`);
  });
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${body.join('')}</sheetData></worksheet>`;
}

/** The workbook, as the bytes of an `.xlsx` file. At least one sheet: an empty list writes one empty sheet. */
export async function writeXlsx(sheets: readonly XlsxSheet[]): Promise<Uint8Array> {
  const list = sheets.length ? sheets : [{ name: 'Sheet1', rows: [] }];
  const names = sheetNames(list);
  const zip = new JSZip();
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${list.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`);
  zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  zip.file('xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names.map((name, i) => `<sheet name="${xmlText(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`);
  zip.file('xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`);
  list.forEach((s, i) => zip.file(`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s.rows)));
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}
