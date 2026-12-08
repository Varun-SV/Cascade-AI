/**
 * Reads back a workbook xlsx.ts wrote, for tests: sheet names, and each
 * cell's value and type ('s' text, 'n' number), shaped like SheetJS's
 * `{ SheetNames, Sheets[name][ref] = { v, t } }` so the tests read the same.
 * It knows only what the writer writes (inline strings and numbers), and is
 * for trusted bytes: not a general spreadsheet parser.
 */
import JSZip from 'jszip';

export interface ReadCell { v: string | number; t: 's' | 'n' }
export interface ReadWorkbook { SheetNames: string[]; Sheets: Record<string, Record<string, ReadCell>> }

const unescape = (s: string): string =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

export async function readXlsx(bytes: Uint8Array | Buffer): Promise<ReadWorkbook> {
  const zip = await JSZip.loadAsync(bytes);
  const workbook = await zip.file('xl/workbook.xml')!.async('string');
  const names = [...workbook.matchAll(/<sheet name="([^"]*)" sheetId="\d+" r:id="rId(\d+)"\/>/g)];
  const out: ReadWorkbook = { SheetNames: [], Sheets: {} };
  for (const [, rawName, id] of names) {
    const name = unescape(rawName!);
    const xml = await zip.file(`xl/worksheets/sheet${id}.xml`)!.async('string');
    const cells: Record<string, ReadCell> = {};
    for (const m of xml.matchAll(/<c r="([A-Z]+\d+)"( t="inlineStr")?>(?:<v>([^<]*)<\/v>|<is><t[^>]*>([\s\S]*?)<\/t><\/is>)<\/c>/g)) {
      cells[m[1]!] = m[2] ? { v: unescape(m[4] ?? ''), t: 's' } : { v: Number(m[3]), t: 'n' };
    }
    out.SheetNames.push(name);
    out.Sheets[name] = cells;
  }
  return out;
}
