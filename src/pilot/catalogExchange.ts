import { readJson } from './files';
import { catalogLimit, parseCatalog, type CatalogEntry } from './model';

const fields = ['sourcePart', 'sourceColor', 'companyPart', 'companyColor'] as const;
const formulaPrefix = /^[\s\u200b\ufeff]*[=+\-@]/u;
const csvTextGuard = "'\t";
const maxFile = 48 * 1024 * 1024;

function readRows(header: unknown[], rows: Iterable<{ number: number; cells: unknown[] }>) {
  if (header.length !== fields.length || !fields.every(field => header.includes(field))) {
    throw new Error(`目录表头需要 ${fields.join('、')} 四列。`);
  }
  const order = fields.map(field => header.indexOf(field));
  const result: CatalogEntry[] = [];
  for (const { number, cells } of rows) {
    if (!cells.some(value => value !== '' && value !== null && value !== undefined)) continue;
    if (result.length === catalogLimit) throw new Error(`目录最多 ${catalogLimit} 条映射。`);
    try {
      if (cells.length !== fields.length) throw new Error();
      result.push(parseCatalog([Object.fromEntries(fields.map((field, index) => [field, cells[order[index]]]))])[0]);
    } catch {
      throw new Error(`目录第 ${number} 行无效。四个字段均需文本，来源字段最多 255 字，企业字段最多 40 字。`);
    }
  }
  return result;
}

export function catalogCsv(entries: CatalogEntry[]) {
  const escape = (value: string) => {
    // A tab is outside the catalog field grammar, distinguishing the guard from literal apostrophes.
    const guarded = formulaPrefix.test(value) ? csvTextGuard + value : value;
    return '"' + guarded.replaceAll('"', '""') + '"';
  };
  return '\uFEFF' + [fields, ...entries.map(entry => fields.map(field => entry[field]))]
    .map(row => row.map(escape).join(',')).join('\r\n') + '\r\n';
}

function* csvRows(csv: string) {
  const valuePattern = /"((?:[^"]|"")*)"|([^",\r\n]*)/y;
  let offset = 0;
  let number = 1;
  while (offset < csv.length) {
    const cells: string[] = [];
    const start = number;
    while (true) {
      valuePattern.lastIndex = offset;
      const match = valuePattern.exec(csv);
      if (!match) throw new Error(`目录第 ${number} 行 CSV 格式无效。`);
      const raw = match[1]?.replaceAll('""', '"') ?? match[2];
      const unguarded = raw.slice(csvTextGuard.length);
      cells.push(raw.startsWith(csvTextGuard) && formulaPrefix.test(unguarded) ? unguarded : raw);
      number += (raw.match(/\r\n|\r|\n/g) ?? []).length;
      offset = valuePattern.lastIndex;
      const next = csv[offset++];
      if (next === ',') continue;
      if (next === '\r' && csv[offset] === '\n') offset++;
      if (next !== undefined && next !== '\r' && next !== '\n') throw new Error(`目录第 ${number} 行 CSV 格式无效。`);
      number++;
      break;
    }
    yield { number: start, cells };
  }
}

export function parseCatalogCsv(value: string) {
  const rows = csvRows(value.replace(/^\uFEFF/, ''));
  return readRows(rows.next().value?.cells ?? [], rows);
}

export async function readCatalogWorkbook(bytes: Blob | ArrayBuffer) {
  const { readSheet } = await import('read-excel-file/universal-single-thread');
  const sheet = await readSheet(bytes, 1, { trim: false }).catch(() => {
    throw new Error('无法读取 Excel 文件，请使用有效的 .xlsx 目录模板。');
  });
  if (!sheet.length || sheet.length > catalogLimit + 1) {
    throw new Error(`Excel 首张工作表需有四列，最多 ${catalogLimit} 条映射。`);
  }
  return readRows(sheet[0], sheet.slice(1).map((cells, index) => ({ number: index + 2, cells })));
}

export async function catalogWorkbook(entries: CatalogEntry[]): Promise<Blob> {
  const { default: writeSheet } = await import('write-excel-file/universal');
  const rows = [
    fields.map(value => ({ value, type: String, fontWeight: 'bold' as const })),
    ...entries.map(entry => fields.map(field => ({ value: entry[field], type: String, format: '@' }))),
  ];
  return writeSheet(rows, { sheet: '料号目录', columns: fields.map(() => ({ width: 24 })) }).toBlob();
}

export async function importCatalog(file: File) {
  if (file.size > maxFile) throw new Error('料号目录文件最大 48 MiB。');
  if (/\.json$/i.test(file.name)) return parseCatalog(await readJson(file, maxFile));
  if (/\.csv$/i.test(file.name)) return parseCatalogCsv(await file.text());
  if (/\.xlsx$/i.test(file.name)) return readCatalogWorkbook(file);
  throw new Error('请选择 JSON、CSV 或 Excel .xlsx 目录文件。');
}
