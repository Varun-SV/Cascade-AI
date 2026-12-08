import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { columnName, writeXlsx } from './xlsx.js';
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
