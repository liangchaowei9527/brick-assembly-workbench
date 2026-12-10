import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { bill, editSteps, generateSteps, inspect, parseCatalog, parseModel, type CatalogEntry } from '../../src/pilot/model';
import { createProject, currentVersion, markExported, publish, publishReasons, recordReview, revise, versionModel } from '../../src/pilot/project';
const publicModel = JSON.parse(readFileSync(new URL('../fixtures/lego-10668-page7-prefix.json', import.meta.url), 'utf8'));
const publicCatalog = JSON.parse(readFileSync(new URL('../fixtures/lego-10668-test-catalog.json', import.meta.url), 'utf8'));

const raw = {
  schemaVersion: 1, name: '测试件',
  parts: [
    { id: 'top', sourcePart: '3004', sourceColor: 'red', type: '1x2', color: 'R', x: 0, y: 1, z: 0, rotation: 90 },
    { id: 'base', sourcePart: '3001', sourceColor: 'yellow', type: '2x4', color: 'Y', x: 0, y: 0, z: 0, rotation: 0 },
  ],
};
const catalog: CatalogEntry[] = [
  { sourcePart: '3001', sourceColor: 'yellow', companyPart: 'P01', companyColor: 'Y1' },
  { sourcePart: '3004', sourceColor: 'red', companyPart: 'P02', companyColor: 'R1' },
];

test('migrates legacy brick layers and generates deterministic supported steps', () => {
  const model = parseModel(raw);
  expect(model.schemaVersion).toBe(2);
  expect(model.parts).toEqual(raw.parts.map(part => ({ ...part, y: part.y * 3, height: 3 })));
  expect(generateSteps(model)).toEqual([['base'], ['top']]);
  expect(inspect(model, generateSteps(model), catalog)).toEqual([]);
  expect(() => parseModel({ schemaVersion: 1, name: '总 BOM', parts: [{ id: 'x', quantity: 9 }] })).toThrow(/位置.*朝向/);
  expect(() => parseModel({ ...raw, parts: [raw.parts[0], raw.parts[0]] })).toThrow(/重复/);
});

test('reports order, path, overlap, missing support, mapping and invalid assignment', () => {
  const model = parseModel(raw);
  expect(inspect(model, [['top'], ['base']], catalog).map(issue => issue.code)).toEqual(expect.arrayContaining(['order', 'path']));
  expect(inspect(model, [['base', 'base']], []).map(issue => issue.code)).toEqual(expect.arrayContaining(['duplicate', 'missing', 'unmapped']));
  expect(inspect(model, generateSteps(model), [...catalog, { ...catalog[0], companyPart: 'P03' }]).map(issue => issue.code)).toContain('ambiguous');
  const moved = parseModel({ ...raw, parts: [{ ...raw.parts[0], y: 2 }, raw.parts[1]] });
  expect(inspect(moved, generateSteps(moved), catalog).map(issue => issue.code)).toContain('support');
  const overlap = parseModel({ ...raw, parts: [{ ...raw.parts[0], y: 0 }, raw.parts[1]] });
  expect(inspect(overlap, generateSteps(overlap), catalog).map(issue => issue.code)).toContain('overlap');
});

test('step commands retain each instance exactly once', () => {
  const steps = [['a', 'b'], ['c'], ['d']];
  const split = editSteps(steps, { type: 'split', step: 0 });
  expect(split).toEqual([['a'], ['b'], ['c'], ['d']]);
  const merge = editSteps(split, { type: 'merge', step: 0 });
  expect(merge).toEqual(steps);
  const moved = editSteps(merge, { type: 'move', id: 'c', from: 1, to: 2 });
  expect(moved).toEqual([['a', 'b'], ['d', 'c']]);
  expect(editSteps(moved, { type: 'reorder', from: 1, to: 0 })).toEqual([['d', 'c'], ['a', 'b']]);
});

test('checks LEGO 10668 page 7 standard-brick prefix against the published quantities', () => {
  const model = parseModel(publicModel);
  const catalog = parseCatalog(publicCatalog);
  const steps = generateSteps(model);
  expect(steps).toEqual([['green'], ['white-1'], ['white-2'], ['pink-1'], ['pink-2']]);
  expect(inspect(model, steps, catalog)).toEqual([]);
  expect(bill(model.parts, catalog).map(row => [row.companyColor, row.ids.length]))
    .toEqual([['LIME', 1], ['WHITE', 2], ['PINK', 2]]);
  expect(() => parseModel({ ...publicModel, parts: [...publicModel.parts,
    { ...publicModel.parts[0], id: 'arch', type: 'arch', y: 5 },
  ] })).toThrow(/arch.*超出支持范围/);
});

test('checks LEGO 11002 flower base against the published rotations and per-step counts', () => {
  const reference = JSON.parse(readFileSync(new URL('../fixtures/lego-11002-pages27-28.json', import.meta.url), 'utf8'));
  const model = parseModel(reference);
  const simulatedCatalog = [
    { sourcePart: '3001', sourceColor: 'blue', companyPart: 'TEST-B24', companyColor: 'BLUE' },
    { sourcePart: '3004', sourceColor: 'blue', companyPart: 'TEST-B12', companyColor: 'BLUE' },
    { sourcePart: '3004', sourceColor: 'purple', companyPart: 'TEST-B12', companyColor: 'PURPLE' },
  ];
  const steps = generateSteps(model);
  expect(steps).toEqual([['base'], ['blue-left', 'blue-right'], ['purple-left', 'purple-right']]);
  expect(model.parts.filter(part => part.type === '1x2').map(part => part.rotation)).toEqual([90, 90, 90, 90]);
  expect(inspect(model, steps, simulatedCatalog)).toEqual([]);
  expect(bill(model.parts, simulatedCatalog).map(row => [row.companyPart, row.companyColor, row.ids.length]))
    .toEqual([['TEST-B24', 'BLUE', 1], ['TEST-B12', 'BLUE', 2], ['TEST-B12', 'PURPLE', 2]]);
});

test('manual confirmations and rebuild reviews stay with the exact exported version', async () => {
  const { defaultStepSettings, saveStepSettings } = await import('../../src/pilot/instructionSettings');
  const model = parseModel({ ...raw, parts: [{ ...raw.parts[0], insertion: 'manual' }, raw.parts[1]] });
  const time = '2026-12-07T10:00:00Z';
  let project = createProject(model, catalog, 'import');
  const review = { reviewer: '模拟复搭者', date: '2026-12-07', notes: '软件验证', outcome: 'pass' as const };
  expect(publishReasons(project)).toContain('请先导出本版本试拼稿 PDF。');
  expect(publishReasons(project)).toContain('还有人工装入步骤未填写操作提示。');
  project = revise(project, { instruction: saveStepSettings(currentVersion(project).instruction!, ['top'], {
    ...defaultStepSettings, tip: '按确认的方向安装上层红砖。',
  }) });
  project = markExported(project, 'csv', time);
  expect(revise(project, { steps: [['top'], ['base']] }).versions).toHaveLength(2);
  expect(recordReview(project, { ...review, confirmedIds: [] })).toBe(project);
  project = markExported(project, 'pdf', time);
  expect(recordReview(project, { ...review, step: 1, confirmedIds: [] })).toBe(project);
  project = recordReview(project, { ...review, confirmedIds: [] });
  expect(publishReasons(project)).toContain('还有待人工确认项。');
  const confirmedIds = inspect(model, currentVersion(project).steps, catalog).map(issue => issue.id);
  project = recordReview(project, { ...review, confirmedIds });
  expect(publishReasons(project)).toEqual([]);
  project = publish(project, time);
  expect(currentVersion(project).publishedAt).toEqual(time);
  const layoutEdit = revise(project, { instruction: saveStepSettings(currentVersion(project).instruction!, ['top'], {
    ...defaultStepSettings, tip: '从指定一侧安装上层红砖。',
  }) });
  expect(currentVersion(layoutEdit)).toMatchObject({ number: 2, reviews: [], publishedAt: undefined, exportedAt: undefined });
  expect(layoutEdit.versions[0]).toBe(project.versions[0]);
  const changed = parseModel({ ...raw, name: '更新模型' });
  project = revise(project, { model: changed, steps: generateSteps(changed) });
  expect(currentVersion(project)).toMatchObject({ number: 2, reviews: [], publishedAt: undefined, exportedAt: undefined });
  expect(versionModel(project).name).toEqual('更新模型');
  expect(versionModel(project, project.versions[0]).name).toEqual('测试件');
  expect(project.versions[0].reviews).toHaveLength(2);
  expect(publishReasons(project)).toContain('本版本还没有通过实物复搭。');
});
