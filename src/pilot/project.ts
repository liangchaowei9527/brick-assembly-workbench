import { generateSteps, inspect, parseCatalog, parseModel, record, type CatalogEntry, type PilotModel, type Steps } from './model';
import { newInstructionSettings, parseInstructionSettings, reconcileSettings, stepSettings, type InstructionSettings } from './instructionSettings';

export type Review = {
  reviewer: string; date: string; outcome: 'pass' | 'revise'; step?: number; notes: string; confirmedIds: string[];
};
export type Version = {
  number: number; model?: PilotModel; steps: Steps; catalog: CatalogEntry[]; exportedAt?: string;
  instructionExportedAt?: string; publishedAt?: string; reviews: Review[]; instruction?: InstructionSettings;
};
type DraftContents = Pick<Version, 'steps' | 'catalog' | 'instruction'> & { model: PilotModel };
export type ProjectCheckpoint = { id: string; name: string; createdAt: string; version: number; contents: DraftContents };
export type SharedRole = 'design' | 'review' | 'publish';
export type SyncLink = { revision: number; baseVersion: number; role: SharedRole; pending?: true };
export type Project = { id: string; model: PilotModel; versions: Version[]; kind: 'import' | 'demo'; checkpoints?: ProjectCheckpoint[]; sync?: SyncLink };
export type ProjectLibrary = { projects: Project[]; activeId?: string };
export type ProjectOperation = { type: 'export'; kind: 'pdf' | 'csv'; file: Blob }
  | { type: 'review'; review: Review } | { type: 'publish' };
export type UpdateProject = (project: Project, message: string, startDownload?: () => void, operation?: ProjectOperation) => Promise<boolean>;

export const libraryKey = 'brick-pilot-library-v1';
export const currentVersion = (project: Project) => project.versions[project.versions.length - 1];
export const versionModel = (project: Project, version = currentVersion(project)) => version.model ?? project.model;
export const versionLabel = (project: Project, version: Version) => `${project.id}-V${String(version.number).padStart(3, '0')}`;
export const exportStatus = (version: Version) => version.publishedAt ? '发布版' : '试拼稿';
export const newProjectId = () => crypto.randomUUID().replaceAll('-', '').slice(0, 16).toUpperCase();

export function createProject(model: PilotModel, catalog: CatalogEntry[], kind: Project['kind']): Project {
  const id = newProjectId();
  return { id, kind, model: immutableSnapshot(model), versions: [{
    number: 1, steps: immutableSnapshot(generateSteps(model)), catalog: immutableSnapshot(catalog),
    reviews: [], instruction: immutableSnapshot(newInstructionSettings()),
  }] };
}

export function immutableSnapshot<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) immutableSnapshot(child);
    Object.freeze(value);
  }
  return value;
}

export function saveCheckpoint(project: Project, name: string, now: string): Project {
  const version = currentVersion(project);
  const contents = {
    steps: immutableSnapshot(version.steps), instruction: immutableSnapshot(version.instruction),
    model: versionModel(project, version), catalog: version.catalog,
  };
  const checkpoint = { id: crypto.randomUUID(), name: name.trim(), createdAt: now, version: version.number, contents };
  return { ...project, checkpoints: [...(project.checkpoints ?? []), checkpoint] };
}

export function restoreCheckpoint(project: Project, checkpoint: ProjectCheckpoint): Project {
  const { model, catalog, steps, instruction } = checkpoint.contents;
  const restored = { model, catalog, steps: immutableSnapshot(steps), instruction: immutableSnapshot(instruction),
    number: currentVersion(project).number + 1, reviews: [] };
  return { ...project, versions: [...project.versions, restored] };
}

function equalContents<T>(before: T, after: T) {
  return before === after || JSON.stringify(before) === JSON.stringify(after);
}

export function revise(project: Project, changes: Partial<Pick<Version, 'steps' | 'catalog' | 'model' | 'instruction'>>): Project {
  const current = currentVersion(project);
  const next = { ...current, ...changes };
  const nextModel = versionModel(project, next);
  const currentModel = versionModel(project, current);
  const equalModels = equalContents(currentModel, nextModel);
  const equalSteps = equalContents(current.steps, next.steps);
  const equalCatalogs = equalContents(current.catalog, next.catalog);
  if (next.instruction && (!equalSteps || !equalModels)) {
    next.instruction = reconcileSettings(next.instruction, currentModel, current.steps, nextModel, next.steps);
  }
  if (equalModels && equalSteps && equalCatalogs && equalContents(current.instruction, next.instruction)) return project;
  next.model = equalModels ? current.model : immutableSnapshot(next.model);
  next.catalog = equalCatalogs ? current.catalog : immutableSnapshot(next.catalog);
  next.steps = equalSteps ? current.steps : immutableSnapshot(next.steps);
  next.instruction = immutableSnapshot(next.instruction);
  if (current.exportedAt || current.instructionExportedAt || current.reviews.length || current.publishedAt
    || current.instruction?.template !== next.instruction?.template) {
    return { ...project, versions: [...project.versions, {
      ...next, number: current.number + 1, exportedAt: undefined, instructionExportedAt: undefined, publishedAt: undefined, reviews: [],
    }] };
  }
  return replaceCurrent(project, next);
}

export function upgradeInstruction(project: Project): Project {
  return currentVersion(project).instruction ? project : revise(project, { instruction: newInstructionSettings() });
}

function replaceCurrent(project: Project, version: Version): Project {
  return { ...project, versions: [...project.versions.slice(0, -1), version] };
}

export function markExported(project: Project, kind: 'pdf' | 'csv', now: string): Project {
  const current = currentVersion(project);
  if (current.exportedAt && (kind === 'csv' || current.instructionExportedAt)) return project;
  return replaceCurrent(project, {
    ...current, exportedAt: current.exportedAt ?? now,
    instructionExportedAt: kind === 'pdf' ? now : current.instructionExportedAt,
  });
}

export function recordReview(project: Project, review: Review): Project {
  const current = currentVersion(project);
  if (!current.instructionExportedAt || current.publishedAt || (review.outcome === 'pass' && review.step !== undefined)) return project;
  return replaceCurrent(project, { ...current, reviews: [...current.reviews, review] });
}

export function publishReasons(project: Project): string[] {
  const current = currentVersion(project);
  const issues = inspect(versionModel(project), current.steps, current.catalog);
  const recent = current.reviews.at(-1);
  const reasons = [];
  if (!current.instructionExportedAt) reasons.push('请先导出本版本试拼稿 PDF。');
  if (issues.some(issue => issue.severity === 'block')) reasons.push('还有阻断问题。');
  if (!recent || recent.outcome !== 'pass' || recent.step !== undefined) reasons.push('本版本还没有通过实物复搭。');
  if (issues.some(issue => issue.severity === 'review' && !recent?.confirmedIds.includes(issue.id))) reasons.push('还有待人工确认项。');
  if (current.instruction && issues.some(issue => issue.code === 'insertion' && issue.step !== undefined
    && !stepSettings(current.instruction, current.steps[issue.step]).tip.trim())) {
    reasons.push('还有人工装入步骤未填写操作提示。');
  }
  if (current.instruction?.pending.length) reasons.push('还有待重新确认的说明书标注。');
  return reasons;
}

export function publish(project: Project, now: string): Project {
  const version = currentVersion(project);
  if (version.publishedAt || publishReasons(project).length) return project;
  return replaceCurrent(project, { ...version, publishedAt: now });
}

function validSteps(value: unknown): value is Steps {
  return Array.isArray(value) && value.length > 0
    && value.every(ids => Array.isArray(ids) && ids.length > 0 && ids.every(id => typeof id === 'string'));
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function readSync(value: unknown): SyncLink | undefined {
  if (!record(value) || !positiveInteger(value.revision) || !positiveInteger(value.baseVersion)
    || (value.role !== 'design' && value.role !== 'review' && value.role !== 'publish')) return undefined;
  return { revision: value.revision, baseVersion: value.baseVersion, role: value.role, ...(value.pending === true && { pending: true }) };
}

function validDate(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function readDate(value: unknown) {
  if (value === undefined || validDate(value)) return value;
  throw new Error('存档中的版本时间无效。');
}

function parseReview(value: unknown, stepCount: number): Review {
  if (!record(value) || typeof value.reviewer !== 'string' || !validDate(value.date) || typeof value.notes !== 'string'
    || (value.outcome !== 'pass' && value.outcome !== 'revise')
    || !Array.isArray(value.confirmedIds) || !value.confirmedIds.every(id => typeof id === 'string')
    || (value.step !== undefined && (!positiveInteger(value.step) || value.step > stepCount || value.outcome === 'pass'))) {
    throw new Error('存档中的复搭记录不完整。');
  }
  const { reviewer, date, outcome, notes, step, confirmedIds } = value;
  return { reviewer, date, outcome, notes, step, confirmedIds };
}

type SnapshotReader = {
  modelKey: 'model' | 'modelRef'; catalogKey: 'catalog' | 'catalogRef';
  model: (value: unknown) => PilotModel; catalog: (value: unknown) => CatalogEntry[];
};
const embeddedSnapshots: SnapshotReader = {
  modelKey: 'model', catalogKey: 'catalog',
  model: value => immutableSnapshot(parseModel(value)), catalog: value => immutableSnapshot(parseCatalog(value)),
};

function parseCheckpoints(value: unknown, reader: SnapshotReader): ProjectCheckpoint[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error('项目历史记录无法读取。');
  const ids = new Set<string>();
  return value.map(item => {
    if (!record(item) || typeof item.id !== 'string' || !item.id || ids.has(item.id) || typeof item.name !== 'string'
      || !item.name.trim() || item.name.length > 60 || !validDate(item.createdAt) || !positiveInteger(item.version)
      || !record(item.contents) || !validSteps(item.contents.steps)) {
      throw new Error('项目历史节点数据不完整。');
    }
    ids.add(item.id);
    return {
      id: item.id, name: item.name, createdAt: item.createdAt, version: item.version,
      contents: {
        model: reader.model(item.contents[reader.modelKey]), steps: immutableSnapshot(item.contents.steps),
        catalog: reader.catalog(item.contents[reader.catalogKey]),
        instruction: immutableSnapshot(parseInstructionSettings(item.contents.instruction)),
      },
    };
  });
}

export function parseLibrary(value: unknown, reader = embeddedSnapshots): ProjectLibrary {
  if (!record(value) || !Array.isArray(value.projects)) throw new Error('项目存档格式无效。');
  const ids = new Set<string>();
  const projects = value.projects.map((item: unknown): Project => {
    if (!record(item) || typeof item.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(item.id) || ids.has(item.id)
      || (item.kind !== 'import' && item.kind !== 'demo') || !Array.isArray(item.versions) || !item.versions.length) {
      throw new Error('存档中的项目编号或版本列表无效。');
    }
    ids.add(item.id);
    const model = reader.model(item[reader.modelKey]);
    let previous = 0;
    const versions = item.versions.map((version: unknown): Version => {
      if (!record(version) || !positiveInteger(version.number) || version.number <= previous || !validSteps(version.steps)
        || !Array.isArray(version.reviews)) throw new Error('存档中的版本编号或步骤无效。');
      previous = version.number;
      const steps = immutableSnapshot(version.steps);
      return {
        number: version.number, steps, catalog: reader.catalog(version[reader.catalogKey]),
        reviews: version.reviews.map(review => parseReview(review, steps.length)),
        model: version[reader.modelKey] === undefined ? undefined : reader.model(version[reader.modelKey]),
        instruction: immutableSnapshot(parseInstructionSettings(version.instruction)), exportedAt: readDate(version.exportedAt),
        instructionExportedAt: readDate(version.instructionExportedAt), publishedAt: readDate(version.publishedAt),
      };
    });
    const sync = readSync(item.sync);
    return { id: item.id, kind: item.kind, model, versions, checkpoints: parseCheckpoints(item.checkpoints, reader), ...(sync && { sync }) };
  });
  const activeId = typeof value.activeId === 'string' && ids.has(value.activeId) ? value.activeId : undefined;
  return { activeId, projects };
}

export function readLibrary(saved: string | null): ProjectLibrary {
  return saved === null ? { projects: [] } : parseLibrary(JSON.parse(saved));
}
