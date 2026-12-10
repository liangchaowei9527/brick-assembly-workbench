import { expect, test } from 'vitest';
import { encodeBackup } from '../../src/pilot/projectBackup';
import { createProject, currentVersion, markExported, recordReview } from '../../src/pilot/project';
import { projectSyncAction } from '../../src/pilot/projectSyncRules';
import { parseCatalog, parseModel } from '../../src/pilot/model';
import demo from '../../src/pilot/fixtures/mini-display.json';
import catalog from '../../src/pilot/fixtures/demo-catalog.json';

const now = '2026-12-09T11:00:00Z';
const draft = createProject(parseModel(demo), parseCatalog(catalog), 'import');
const archive = (project = draft) => JSON.parse(encodeBackup({ projects: [project] })) as unknown;
const run = (action: string, extra = {}) => projectSyncAction({
  action, id: draft.id, version: 1, now, reviewer: '复搭员', ...extra,
});

test('ordinary edits cannot inject export, review or publishing state', () => {
  const forged = markExported(draft, 'pdf', now);
  expect(() => run('edit', { previous: archive(), incoming: archive(forged) })).toThrow('操作接口');
  expect(() => run('publish', { previous: archive() })).toThrow('试拼稿');
});

test('review is bound to current version, server identity and known issue IDs', () => {
  const exported = markExported(draft, 'pdf', now);
  const review = { reviewer: '用户填写的账号', date: '2026-12-09', outcome: 'pass', notes: '', confirmedIds: [] };
  expect(() => run('review', { previous: archive(exported), version: 2, review })).toThrow('版本');
  expect(() => run('review', { previous: archive(exported), review: { ...review, confirmedIds: ['missing'] } })).toThrow('人工确认');
  const accepted = run('review', { previous: archive(exported), review }).project;
  expect(currentVersion(accepted).reviews[0].reviewer).toBe('复搭员');
  expect(currentVersion(run('publish', { previous: archive(recordReview(exported, currentVersion(accepted).reviews[0])) }).project).publishedAt).toBe(now);
});
