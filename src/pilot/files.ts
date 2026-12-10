import { modelFileLimit, parseLDrawWithLibrary } from './ldraw';
import { openLDrawLibrary } from './ldrawLibrary';
import { parseModel, record, type PilotModel } from './model';
import { backupFileLimit, isProjectBackup, parseBackup } from './projectBackup';
import type { ProjectLibrary } from './project';

export function downloadFile(contents: Blob, name: string) {
  const url = URL.createObjectURL(contents);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  try {
    link.click();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 20_000);
  }
}

export async function readJson(file: File, maxBytes = 1024 * 1024): Promise<unknown> {
  if (file.size > maxBytes) throw new Error(`JSON 文件最大 ${maxBytes / (1024 * 1024)} MiB。`);
  try {
    return JSON.parse((await file.text()).replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('文件无法解析，请选择有效的 JSON 文件。');
  }
}

function parseModelJson(data: unknown) {
  if (isProjectBackup(data)) throw new Error('已识别项目备份，请在工作台使用「导入项目备份」。');
  if (Array.isArray(data) && data.some(row => record(row) && ('companyPart' in row || 'companyColor' in row))) {
    throw new Error('已识别料号目录。请先打开对应模型，再进入「料号目录」并选择「导入料号目录 JSON」。');
  }
  return parseModel(data);
}

export async function readModel(file: File) {
  if (/\.json$/i.test(file.name)) return parseModelJson(await readJson(file, modelFileLimit));
  if (!/\.(?:ldr|mpd)$/i.test(file.name)) throw new Error('请选择 JSON、LDR 或 MPD 模型文件。');
  if (file.size > modelFileLimit) throw new Error('LDraw 文件最大 16 MiB。');
  const [text, readPart] = await Promise.all([file.text(), openLDrawLibrary()]);
  return parseLDrawWithLibrary(text, file.name, readPart);
}

type ProjectImport = { kind: 'model'; model: PilotModel } | { kind: 'backup'; library: ProjectLibrary };

export async function readProjectImport(file: File): Promise<ProjectImport> {
  if (!/\.json$/i.test(file.name)) return { kind: 'model', model: await readModel(file) };
  const json = await readJson(file, backupFileLimit);
  if (isProjectBackup(json)) return { kind: 'backup', library: parseBackup(json) };
  if (file.size > modelFileLimit) throw new Error(`模型 JSON 文件最大 ${modelFileLimit / (1024 * 1024)} MiB。`);
  return { kind: 'model', model: parseModelJson(json) };
}

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : '操作失败，请重试。';
}
