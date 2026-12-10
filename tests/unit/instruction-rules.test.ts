import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { editSteps, inspect, parseCatalog, parseModel } from '../../src/pilot/model';
import { createProject, currentVersion, markExported, readLibrary, recordReview, revise } from '../../src/pilot/project';

const fixture = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const present = fixture('../../docs/pilot/full-present/model.json');
const presentCatalog = fixture('../../docs/pilot/full-present/catalog.json');
const demo = fixture('../../src/pilot/fixtures/mini-display.json');
const demoCatalog = fixture('../../src/pilot/fixtures/demo-catalog.json');

const presentProject = () => createProject(parseModel(present), parseCatalog(presentCatalog), 'import');

test('uses only the high studs of a rotated slope for placement arrows and contacts', async () => {
  const { indexInstructions } = await import('../../src/pilot/instructionData');
  const model = parseModel({ name: '转向斜坡', schemaVersion: 2, parts: [
    { ...demo.parts[0], id: 'slope', type: 'slope-1x2', x: 0, y: 0, z: 0, rotation: 90 },
    { ...demo.parts[7], id: 'high', type: '1x1', x: 1, y: 3, z: 0, rotation: 0 },
    { ...demo.parts[7], id: 'low', type: '1x1', x: 0, y: 3, z: 0, rotation: 0 },
  ] });
  const project = createProject(model, [], 'import');
  const step = indexInstructions(project, currentVersion(project)).materializeStep(1);
  expect(step.placements.find(item => item.part.id === 'high')).toMatchObject({ mode: 'vertical', contacts: [{ x: 1, z: 0 }] });
  expect(step.placements.find(item => item.part.id === 'low')).toMatchObject({ mode: 'uncertain', contacts: [] });
});

test('adds a zoomed assembly panel and keeps a locator for a small target on a wide model', async () => {
  const { indexInstructions } = await import('../../src/pilot/instructionData');
  const model = parseModel({ name: '宽底座', schemaVersion: 2, parts: [
    { ...demo.parts[0], id: 'base', type: 'baseplate-32x32', x: 0, y: -.5, z: 0, height: .5 },
    { ...demo.parts[7], id: 'target', type: '1x1', x: 26, y: 0, z: 20 },
  ] });
  const project = createProject(model, [], 'import');
  const index = indexInstructions(project, currentVersion(project));
  expect(index.steps[0].focus).toBe(false);
  expect(index.steps[1]).toMatchObject({ focus: true, complex: true, showLocal: true });
  expect(index.materializeStep(1).placements[0]).toMatchObject({ mode: 'vertical', contacts: [{ x: 26, z: 20 }] });
});

test('the pagination index keeps summaries and materializes nonsequential diagrams on demand', async () => {
  const { indexInstructions } = await import('../../src/pilot/instructionData');
  const project = presentProject();
  const index = indexInstructions(project, currentVersion(project));
  expect(index.steps).toHaveLength(5);
  expect(index.steps[4]).toMatchObject({ showLocal: true });
  expect(index.steps[4]).not.toHaveProperty('visible');
  expect(index.steps[4]).not.toHaveProperty('prior');
  expect(index.steps[4]).not.toHaveProperty('placements');
  const last = index.materializeStep(4);
  const first = index.materializeStep(0);
  expect(last.visible).toHaveLength(9);
  expect(last.prior).toBeInstanceOf(Map);
  expect(first.visible).toEqual(first.added);
  expect(first.prior.size).toBe(0);
  expect(index.materializeStep(4)).toEqual(last);
});

test('present step 5 uses the real diagonal studs and outward directions', async () => {
  const { illustrationSteps } = await import('../../src/pilot/instructionData');
  const project = presentProject();
  const steps = illustrationSteps(project, currentVersion(project));
  expect(steps.map(step => step.added.length)).toEqual([2, 2, 2, 1, 2]);
  const last = steps[4];
  expect(last.cards.map(card => card.label)).toEqual(['黄色 1×2 ×2']);
  expect(last.showLocal).toBe(true);
  expect(last.placements.map(({ part, contacts, extension, mode }) => ({
    id: part.id, contacts: contacts.map(({ x, z }) => [x, z]), extension, mode,
  }))).toEqual([
    { id: 'yellow-loop-right', contacts: [[2, 1]], extension: [1, 0], mode: 'vertical' },
    { id: 'yellow-loop-left', contacts: [[1, 2]], extension: [-1, 0], mode: 'vertical' },
  ]);
});

test('manual placement omits inferred insertion and pick groups retain visual and mapping differences', async () => {
  const { illustrationSteps } = await import('../../src/pilot/instructionData');
  const project = presentProject();
  const model = { ...project.model, parts: project.model.parts.map(part => part.id === 'yellow-loop-right'
    ? { ...part, insertion: 'manual' as const, sourcePart: 'unknown', color: 'S' as const } : part) };
  const step = illustrationSteps(project, { ...currentVersion(project), model })[4];
  expect(step.cards.map(card => [card.label, card.status, card.partNumber])).toEqual([
    ['灰色 1×2 ×1', 'unmapped', 'unknown'], ['黄色 1×2 ×1', 'matched', 'TEST-B12'],
  ]);
  expect(step.placements.map(item => item.mode)).toEqual(['manual', 'vertical']);
});

test('duplicate-looking enterprise parts share card and position numbers', async () => {
  const { illustrationSteps } = await import('../../src/pilot/instructionData');
  const project = presentProject();
  const version = currentVersion(project);
  const model = { ...project.model, parts: project.model.parts.map(part => part.id === 'yellow-loop-right'
    ? { ...part, sourcePart: '3004-alt' } : part) };
  const illustrated = illustrationSteps(project, { ...version, model, catalog: [...version.catalog, {
    sourcePart: '3004-alt', sourceColor: 'yellow', companyPart: 'TEST-B12-ALT', companyColor: 'YELLOW',
  }] })[4];
  expect(illustrated.cards.map(card => [card.partNumber, card.tag])).toEqual([['TEST-B12-ALT', 1], ['TEST-B12', 2]]);
  expect(illustrated.placements.map(item => [item.part.id, item.tag])).toEqual([['yellow-loop-right', 1], ['yellow-loop-left', 2]]);
});

test('a brick hidden in the default projection gets a local placement view', async () => {
  const { illustrationSteps } = await import('../../src/pilot/instructionData');
  const model = parseModel({ name: '遮挡回归', schemaVersion: 1, parts: [
    ...[0, 1, 2, 3].map(y => ({ ...demo.parts[7], id: `column-${y}`, x: 4, z: 4, y })),
    { ...demo.parts[7], id: 'hidden', x: 0, z: 0, y: 0 },
    { ...demo.parts[3], id: 'bridge-1', x: 0, z: 0, y: 1 },
    { ...demo.parts[3], id: 'bridge-2', x: 2, z: 1, y: 2, rotation: 90 },
    { ...demo.parts[4], id: 'bridge-3', x: 3, z: 3, y: 3 },
    { ...demo.parts[4], id: 'bridge-4', x: 3, z: 4, y: 4, rotation: 0 },
  ] });
  const catalog = parseCatalog(demoCatalog);
  const steps = model.parts.map(part => [part.id]);
  expect(inspect(model, steps, catalog)).toEqual([]);
  const project = revise(createProject(model, catalog, 'import'), { steps });
  const step = illustrationSteps(project, currentVersion(project))[4];
  expect(step.placements[0]).toMatchObject({ mode: 'ground', anchor: undefined });
  expect(step.showLocal).toBe(true);
  expect(step.notes).toContain('主图虚线标出被遮挡的新增砖。');
});

test('notes stay tied to instance groups, and detached notes block publication', async () => {
  const { saveStepSettings, stepSettings } = await import('../../src/pilot/instructionSettings');
  const { publishReasons } = await import('../../src/pilot/project');
  let project = presentProject();
  const draft = currentVersion(project);
  const ids = draft.steps[4];
  const instruction = saveStepSettings(draft.instruction!, ids, {
    view: 'back', local: 'show', solo: true, tip: '每条只压住一颗凸点。',
  });
  project = revise(project, { instruction });
  const swapped = editSteps(currentVersion(project).steps, { type: 'reorder', from: 4, to: 0 });
  const moved = currentVersion(revise(project, { steps: swapped }));
  expect(stepSettings(moved.instruction, swapped[0])).toMatchObject({ view: 'back', tip: '' });
  expect(moved.instruction?.pending[0].tip).toBe('每条只压住一颗凸点。');
  const split = editSteps(currentVersion(project).steps, { type: 'split', step: 4 });
  const merged = editSteps(currentVersion(project).steps, { type: 'merge', step: 3 });
  const crossStep = editSteps(currentVersion(project).steps, { type: 'move', id: ids[0], from: 4, to: 3 });
  for (const steps of [merged, crossStep]) {
    const updated = currentVersion(revise(project, { steps }));
    expect(steps.every(group => !stepSettings(updated.instruction, group).tip)).toBe(true);
    expect(updated.instruction?.pending).toHaveLength(1);
  }
  let changed = revise(project, { steps: split });
  expect(stepSettings(currentVersion(changed).instruction, split[4]).tip).toBe('');
  expect(currentVersion(changed).instruction?.pending[0]).toMatchObject({ ids: [...ids].sort() });
  changed = markExported(changed, 'pdf', '2026-12-07');
  changed = recordReview(changed, { reviewer: '软件模拟', date: '2026-12-07', outcome: 'pass', notes: '', confirmedIds: [] });
  expect(publishReasons(changed)).toContain('还有待重新确认的说明书标注。');
  const restored = readLibrary(JSON.stringify({ projects: [changed] })).projects[0];
  expect(currentVersion(restored).instruction?.pending).toEqual(currentVersion(changed).instruction?.pending);
});
