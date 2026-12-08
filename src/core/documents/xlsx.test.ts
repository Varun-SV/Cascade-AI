import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { MAX_CELL_CHARS, MAX_COLS, MAX_ROWS, XlsxLimitError, columnName, writeXlsx } from './xlsx.js';
import { renderXlsx } from './render.js';
import { parseDelimitedRows } from './blocks.js';
import { readXlsx } from './xlsx-read.test-support.js';

describe('writeXlsx', () => {
  it('writes text as text and numbers as numbers, cell by cell', async () => {
    const wb = await readXlsx(await writeXlsx([{ name: 'Data', rows: [['name', 'score'], ['Ada', 99], ['007', 1.5]] }]));
    expect(wb.SheetNames).toEqual(['Data']);
    expect(wb.Sheets['Data']).toEqual({
      A1: { v: 'name', t: 's' }, B1: { v: 'score', t: 's' },
      A2: { v: 'Ada', t: 's' }, B2: { v: 99, t: 'n' },
      A3: { v: '007', t: 's' }, B3: { v: 1.5, t: 'n' },
    });
  });

  it('escapes XML, keeps spaces and line breaks, and drops characters XML forbids', async () => {
    const bytes = await writeXlsx([{ name: 'S', rows: [['<b>&"x"</b>', '  padded  ', 'a\nb', 'bell\u0007']] }]);
    const wb = await readXlsx(bytes);
    expect(wb.Sheets['S']!['A1']!.v).toBe('<b>&"x"</b>');
    expect(wb.Sheets['S']!['B1']!.v).toBe('  padded  ');
    expect(wb.Sheets['S']!['C1']!.v).toBe('a\nb');
    expect(wb.Sheets['S']!['D1']!.v).toBe('bell');
  });

  it('gives sheets names Excel takes: no forbidden characters, at most 31, unique ignoring case', async () => {
    const long = 'x'.repeat(40);
    const wb = await readXlsx(await writeXlsx([
      { name: 'a/b:c', rows: [] }, { name: 'Sheet', rows: [] }, { name: 'sheet', rows: [] }, { name: long, rows: [] }, { name: '  ', rows: [] },
    ]));
    expect(wb.SheetNames).toEqual(['a b c', 'Sheet', 'sheet 2', 'x'.repeat(31), 'Sheet5']);
  });

  it('cleans sheet names before the fallback and the uniqueness check, as the workbook file names them', async () => {
    const zip = await JSZip.loadAsync(await writeXlsx([
      { name: 'Data\u0001', rows: [] }, { name: 'Data', rows: [] }, { name: '\u0001\u0002', rows: [] }, { name: 'Tab\there', rows: [] },
    ]));
    const xml = await zip.file('xl/workbook.xml')!.async('string');
    expect([...xml.matchAll(/<sheet name="([^"]*)"/g)].map((m) => m[1])).toEqual(['Data', 'Data 2', 'Sheet3', 'Tab here']);
  });

  it('refuses data past Excel\'s limits, saying which and where, instead of cutting it', async () => {
    await expect(writeXlsx([{ name: 'Big', rows: [['x', 'y'.repeat(MAX_CELL_CHARS + 1)]] }]))
      .rejects.toThrow(/^Cell B1 of sheet "Big" has 32,768 characters; an Excel cell holds at most 32,767\./);
    await expect(writeXlsx([{ name: 'Wide', rows: [Array.from({ length: MAX_COLS + 1 }, () => 1)] }]))
      .rejects.toThrow(/Row 1 of sheet "Wide" has 16,385 columns; an Excel sheet holds at most 16,384 \(to column XFD\)/);
    await expect(writeXlsx([{ name: 'Long', rows: Array.from({ length: MAX_ROWS + 1 }, () => []) }]))
      .rejects.toBeInstanceOf(XlsxLimitError);
    // A cell at the limit is kept whole.
    const wb = await readXlsx(await writeXlsx([{ name: 'S', rows: [['z'.repeat(MAX_CELL_CHARS)]] }]));
    expect((wb.Sheets['S']!['A1']!.v as string).length).toBe(MAX_CELL_CHARS);
  });

  it('keeps every row of a CSV past the 5,000 the preview parser stops at', async () => {
    const csv = ['n', ...Array.from({ length: 6000 }, (_, i) => String(i))].join('\n');
    const wb = await readXlsx(await renderXlsx(csv));
    expect(wb.Sheets['Sheet1']!['A6001']!.v).toBe('5999');
  });

  it('counts only the rows it keeps toward the parser cap, and says when one was left out', () => {
    // Blank lines no longer use up the cap: the later record is kept.
    expect(parseDelimitedRows('a\n\n\n\n\nb', '', 2)).toEqual({ rows: [['a'], ['b']], truncated: false });
    // A record past the cap is reported, not silently dropped.
    expect(parseDelimitedRows('a\n\n\n\nb\nc', '', 2)).toEqual({ rows: [['a'], ['b']], truncated: true });
    expect(parseDelimitedRows('a\nb\n\n\n', '', 2)).toEqual({ rows: [['a'], ['b']], truncated: false });
  });

  it('refuses a CSV with more rows than a sheet holds instead of exporting part of it', async () => {
    const csv = '1\n\n'.repeat(MAX_ROWS) + 'last';
    await expect(renderXlsx(csv)).rejects.toThrow(/^The data has more than 1,048,576 rows; an Excel sheet holds at most that many\./);
  }, 60_000);

  it('leaves empty cells out, keeps a number that is not finite as text, and writes one sheet for none', async () => {
    const wb = await readXlsx(await writeXlsx([{ name: 'S', rows: [['', 'b', ''], [Number.NaN]] }]));
    expect(wb.Sheets['S']).toEqual({ B1: { v: 'b', t: 's' }, A2: { v: 'NaN', t: 's' } });
    expect((await readXlsx(await writeXlsx([]))).SheetNames).toEqual(['Sheet1']);
  });

  it('is a complete package: content types, relationships, the workbook and each sheet', async () => {
    const zip = await JSZip.loadAsync(await writeXlsx([{ name: 'A', rows: [['x']] }, { name: 'B', rows: [[1]] }]));
    expect(Object.keys(zip.files).sort()).toEqual([
      '[Content_Types].xml', '_rels/', '_rels/.rels', 'xl/', 'xl/_rels/', 'xl/_rels/workbook.xml.rels', 'xl/workbook.xml',
      'xl/worksheets/', 'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml',
    ]);
    expect(await zip.file('[Content_Types].xml')!.async('string')).toContain('/xl/worksheets/sheet2.xml');
  });
});

describe('columnName', () => {
  it('counts columns as Excel does', () => {
    expect([0, 25, 26, 51, 52, 701, 702, 16_383].map(columnName)).toEqual(['A', 'Z', 'AA', 'AZ', 'BA', 'ZZ', 'AAA', 'XFD']);
  });
});
