import { bomCsv } from './bomCsv';
import { inspect, record, type Steps } from './model';
import {
  currentVersion, markExported, publish, publishReasons, recordReview, versionModel, type Project, type Review, type Version,
} from './project';
import { parseBackup } from './projectBackup';

type Request = {
  action: string; id: string; version?: number; now: string; reviewer: string;
  previous?: unknown; incoming?: unknown; review?: unknown; kind?: 'pdf' | 'csv';
};

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const sealed = (version: Version) => Boolean(version.exportedAt || version.instructionExportedAt || version.publishedAt || version.reviews.length);

function readProject(data: unknown, id: string) {
  const { projects } = parseBackup(data);
  if (projects.length !== 1 || projects[0].id !== id) throw new Error('同步备份必须仅包含指定的项目。');
  return { ...projects[0], sync: undefined };
}

function checkAssignment(project: Project, version: Version) {
  const remaining = new Set(versionModel(project, version).parts.map(part => part.id));
  const steps: Steps = version.steps;
  if (steps.length > remaining.size || steps.some(step => step.some(id => !remaining.delete(id))) || remaining.size) {
    throw new Error('每个零件实例必须恰好分配到一个非空步骤。');
  }
}

function edit(previous: Project, next: Project) {
  const current = currentVersion(previous);
  const edited = currentVersion(next);
  const appended = next.versions.slice(previous.versions.length);
  const revising = appended.length > 0 && appended.every((version, index) => version.number === current.number + index + 1 && !sealed(version));
  const retainedDraft = next.versions[previous.versions.length - 1];
  const draftEditable = retainedDraft && !sealed(current) && !sealed(retainedDraft) && retainedDraft.number === current.number
    && retainedDraft.instruction?.template === current.instruction?.template;
  const inPlace = draftEditable && next.versions.length === previous.versions.length;
  const checkpointOnly = same(previous.versions, next.versions);
  const previousHistory = previous.checkpoints ?? [];
  const incomingHistory = next.checkpoints ?? [];
  if (!same(previous.model, next.model) || previous.kind !== next.kind
    || !same(previousHistory, incomingHistory.slice(0, previousHistory.length))
    || incomingHistory.slice(previousHistory.length).some(node => node.version < current.number || node.version > edited.number)) {
    throw new Error('项目基础模型、历史节点或项目类型发生冲突。');
  }
  if (checkpointOnly) return next;
  const historical = previous.versions.length - 1;
  if ((!revising && !inPlace) || !same(previous.versions.slice(0, historical), next.versions.slice(0, historical))
    || (revising && !same(current, retainedDraft) && !draftEditable) || sealed(edited)) {
    throw new Error('试拼稿、审核和发布状态需要通过各自的操作接口更新，历史版本只读。');
  }
  for (const version of draftEditable ? [retainedDraft, ...appended] : appended) checkAssignment(next, version);
  return next;
}

function verifiedReview(value: unknown, reviewer: string, project: Project, version: Version): Review {
  if (!record(value) || typeof value.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.date)
    || !Number.isFinite(Date.parse(value.date)) || new Date(value.date).toISOString().slice(0, 10) !== value.date
    || typeof value.notes !== 'string' || value.notes.length > 1000
    || (value.outcome !== 'pass' && value.outcome !== 'revise')
    || (value.outcome === 'revise' && !value.notes.trim())
    || (value.step !== undefined && (value.outcome === 'pass' || typeof value.step !== 'number' || !Number.isInteger(value.step)
      || value.step < 1 || value.step > version.steps.length))
    || !Array.isArray(value.confirmedIds) || !value.confirmedIds.every(id => typeof id === 'string')) {
    throw new Error('复搭结论、日期、关联步骤或备注无效。');
  }
  const known = new Set(inspect(versionModel(project), version.steps, version.catalog)
    .filter(issue => issue.severity === 'review').map(issue => issue.id));
  const confirmedIds = [...new Set<string>(value.confirmedIds)];
  if (confirmedIds.some(id => !known.has(id))) throw new Error('复搭记录包含该版本未知的人工确认项。');
  return { reviewer, date: value.date, notes: value.notes, outcome: value.outcome, step: value.step, confirmedIds };
}

export function projectSyncAction(request: Request): { project: Project; csv?: string } {
  const { action, id, now } = request;
  if (action === 'create') {
    const project = readProject(request.incoming, id);
    const version = currentVersion(project);
    checkAssignment(project, version);
    if (!sealed(version)) return { project };
    const { number, ...draft } = version;
    return { project: { ...project, versions: [...project.versions, {
      ...draft, number: number + 1, exportedAt: undefined, instructionExportedAt: undefined, publishedAt: undefined, reviews: [],
    }] } };
  }
  const project = readProject(request.previous, id);
  const version = currentVersion(project);
  if (version.number !== request.version) throw new Error('当前项目版本已变化，请刷新后重试。');
  if (action === 'edit') return { project: edit(project, readProject(request.incoming, id)) };
  if (action === 'export') {
    if (version.publishedAt || !request.kind) throw new Error('已发布版本的试拼稿只读。');
    return { project: markExported(project, request.kind, now), ...(request.kind === 'csv' && { csv: bomCsv(project, version) }) };
  }
  if (action === 'review') {
    if (!version.instructionExportedAt || version.publishedAt) throw new Error('只有当前未发布的试拼稿版本可以复搭。');
    const review = verifiedReview(request.review, request.reviewer, project, version);
    if (review.date > now.slice(0, 10)) throw new Error('复搭日期不能晚于服务端当天。');
    return { project: recordReview(project, review) };
  }
  if (action === 'publish') {
    const reasons = publishReasons(project);
    if (version.publishedAt || reasons.length) throw new Error(reasons.join(' ') || '该版本已经发布。');
    return { project: publish(project, now) };
  }
  throw new Error('未知项目同步操作。');
}
