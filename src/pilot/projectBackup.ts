import { parseLibrary, type ProjectLibrary } from './project';
import { record } from './model';
import { portableLibrary, ProjectPool } from './projectPool';

const format = 'brick-pilot-backup';
export const backupFileLimit = 64 * 1024 * 1024;

export function isProjectBackup(value: unknown): value is Record<string, unknown> {
  return record(value) && value.format === format;
}

export function encodeBackup(library: ProjectLibrary) {
  const projects = library.projects.map(project => project.sync ? { ...project, sync: undefined } : project);
  return JSON.stringify({ format, schemaVersion: 2, library: portableLibrary({ ...library, projects }) });
}

export function parseBackup(value: unknown) {
  if (!isProjectBackup(value) || (value.schemaVersion !== 1 && value.schemaVersion !== 2)) {
    throw new Error('请选择工作台生成的项目备份 JSON（格式版本 1 或 2）。');
  }
  if (value.schemaVersion === 1) return parseLibrary(value.library);
  const library = value.library;
  if (!record(library) || !record(library.pool) || !record(library.pool.models) || !record(library.pool.catalogs)) {
    throw new Error('项目备份缺少模型和料号目录引用池。');
  }
  const pool = new ProjectPool();
  for (const [id, model] of Object.entries(library.pool.models)) pool.readModel(id, model);
  for (const [id, catalog] of Object.entries(library.pool.catalogs)) pool.readCatalog(id, catalog);
  return pool.hydrate(library);
}

export function mergeBackup(local: ProjectLibrary, backup: ProjectLibrary) {
  // Normalize both sides before comparison so equivalent legacy records deduplicate.
  const known = new Map(parseLibrary(local).projects.map(project => [project.id, JSON.stringify({ ...project, sync: undefined })]));
  const additions = backup.projects.filter(project => {
    const existing = known.get(project.id);
    if (existing === undefined) return true;
    if (existing !== JSON.stringify({ ...project, sync: undefined })) throw new Error(`项目编号冲突（${project.id}）。本地存档未修改。`);
    return false;
  });
  return {
    count: additions.length,
    library: additions.length ? {
      projects: [...local.projects, ...additions],
      activeId: local.activeId ?? backup.activeId ?? additions[0].id,
    } : local,
  };
}
