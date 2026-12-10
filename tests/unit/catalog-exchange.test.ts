import { expect, test } from 'vitest';
import { catalogCsv, catalogWorkbook, parseCatalogCsv, readCatalogWorkbook } from '../../src/pilot/catalogExchange';

const entries = [
  { sourcePart: '0001', sourceColor: '07', companyPart: '零件"A', companyColor: '=2+3' },
  { sourcePart: '001A', sourceColor: '蓝色', companyPart: "'=文本", companyColor: '01' },
];

test('CSV safely round trips quoted text, formula-like values and leading zeroes', () => {
  const csv = catalogCsv(entries);
  expect(csv).toContain(`"'\t=2+3"`);
  expect(parseCatalogCsv(csv)).toEqual(entries);
  expect(() => parseCatalogCsv(csv + '"bad\nformat",x,y,z\r\n')).toThrow('第 4 行');
});

test('XLSX keeps catalog values typed as text', async () => {
  expect(await readCatalogWorkbook(await catalogWorkbook(entries))).toEqual(entries);
});
