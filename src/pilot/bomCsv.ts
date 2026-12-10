import { bill } from './model';
import { exportStatus, versionLabel, versionModel, type Project, type Version } from './project';

export const csvMappingStatus = { matched: '已匹配', unmapped: '未匹配', ambiguous: '有歧义' };

export function bomCsv(project: Project, version: Version) {
  const label = versionLabel(project, version);
  const rows = bill(versionModel(project, version).parts, version.catalog);
  function cell(value: string | number) {
    const data = String(value);
    const safe = /^[\s\u200b\ufeff]*[=+\-@]/u.test(data) ? "'" + data : data;
    return '"' + safe.replaceAll('"', '""') + '"';
  }
  return '\uFEFF' + [
    ['版本号', '状态', '企业料号', '企业色号', '数量', '匹配状态', '未解析原始料号', '未解析原始颜色'],
    ...rows.map(row => [label, exportStatus(version), row.companyPart, row.companyColor, row.ids.length,
      csvMappingStatus[row.status], row.sourcePart, row.sourceColor]),
  ].map(row => row.map(cell).join(',')).join('\r\n') + '\r\n';
}
