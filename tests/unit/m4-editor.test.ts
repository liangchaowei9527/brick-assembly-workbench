import { expect, test } from 'vitest';
import { bill, generateSteps, inspect, parseModel } from '../../src/pilot/model';
import { assignBag, bagFilter, clusteredSteps, instanceFilter, moveBatch, scopedParts } from '../../src/pilot/largeSet';
import { parseLDraw } from '../../src/pilot/ldraw';
import { makePanel, panelCatalog } from '../fixtures/m4-panel';
import { indexInstructions } from '../../src/pilot/instructionData';
import { createProject, currentVersion, revise } from '../../src/pilot/project';
import { defaultStepSettings, saveStepSettings } from '../../src/pilot/instructionSettings';

const part = { type: '1x2', color: 'R', sourcePart: '3004', sourceColor: '4', x: 0, y: 0, z: 0, rotation: 0 };
const model = parseModel({
  schemaVersion: 2, name: 'M4 scope', bags: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }],
  submodels: [{ id: 'outer', name: '外层' }, { id: 'inner', name: '内层' }],
  submodelInstances: [{ id: 'a1', submodelId: 'outer', bagId: 'a' }, { id: 'a2', submodelId: 'inner', parentId: 'a1' },
    { id: 'b1', submodelId: 'inner', bagId: 'b' }],
  parts: [
    { ...part, id: 'base', bagId: 'a', submodelInstanceId: 'a2' },
    { ...part, id: 'top', bagId: 'a', submodelInstanceId: 'a2', y: 3 },
    { ...part, id: 'next', submodelInstanceId: 'b1', x: 3 },
    { ...part, id: 'loose', x: 6 },
  ],
});

test('scopes repeated components by their instance ancestry and keeps the full BOM after reassignment', () => {
  expect(scopedParts(model, bagFilter('a'), instanceFilter('a1')).map(({ id }) => id)).toEqual(['base', 'top']);
  expect(scopedParts(model, bagFilter('b'), instanceFilter('a1'))).toEqual([]);
  expect(scopedParts(model, 'unassigned', '').map(({ id }) => id)).toEqual(['loose']);
  const edited = assignBag(model, ['loose'], 'b');
  expect(scopedParts(edited, bagFilter('b'), '').map(({ id }) => id)).toEqual(['next', 'loose']);
  expect(bill(edited.parts, [])).toEqual(bill(model.parts, []));
  const unassigned = parseModel(assignBag(model, ['next'], undefined));
  expect(scopedParts(unassigned, 'unassigned', '').map(({ id }) => id)).toEqual(['next', 'loose']);
});

test('clusters deterministically and keeps support in a separate earlier step', () => {
  const steps = clusteredSteps(model);
  expect(steps).toEqual(clusteredSteps(model));
  expect(steps.flat().sort()).toEqual(model.parts.map(({ id }) => id).sort());
  expect(inspect(model, steps, []).filter(({ code }) => code === 'order')).toEqual([]);
});

test('batch edits reject boundary and dependency violations without changing the source steps', () => {
  const steps = generateSteps(model);
  expect(() => moveBatch(model, steps, ['base'], 1, [])).toThrow('装配先后');
  expect(() => moveBatch(model, steps, ['next'], 0, [])).toThrow('分包');
  expect(steps).toEqual(generateSteps(model));
  const plain = parseModel({ schemaVersion: 2, name: 'batch', parts: model.parts.map(({ id, x }) => ({ ...part, id, x: id === 'top' ? 9 : x })) });
  expect(moveBatch(plain, [['base', 'top'], ['next', 'loose']], ['top', 'base'], 1, [])).toEqual([['next', 'loose', 'base', 'top']]);
});

test('partitions the original 1,033-piece nested panel without losing instances or introducing blockers', () => {
  const model = parseLDraw(makePanel(8), 'panel.mpd');
  expect(model.parts).toHaveLength(1033);
  expect(model.bags).toHaveLength(4);
  expect(model.submodelInstances).toHaveLength(16);
  const start = performance.now();
  const steps = clusteredSteps(model);
  const clusterMs = performance.now() - start;
  expect(steps).toHaveLength(265);
  expect(new Set(steps.flat()).size).toBe(model.parts.length);
  expect(steps.every(step => step.length > 0 && step.length <= 4)).toBe(true);
  expect(inspect(model, steps, panelCatalog).filter(({ severity }) => severity === 'block')).toEqual([]);
  const batchStart = performance.now();
  const revised = moveBatch(model, steps, steps[1], 2, panelCatalog);
  expect(revised).toHaveLength(264);
  expect(revised.flat().sort()).toEqual(steps.flat().sort());
  console.info('M4 large panel', { parts: model.parts.length, steps: steps.length, clusterMs: Math.round(clusterMs),
    batchValidationMs: Math.round(performance.now() - batchStart) });
});

test('shows repetition only for equivalent independent assemblies and counts both instances', () => {
  const repeated = parseModel({
    schemaVersion: 2, name: 'repeated', submodels: [{ id: 'sub', name: '模块' }],
    submodelInstances: [{ id: 'left', submodelId: 'sub' }, { id: 'right', submodelId: 'sub' }],
    parts: [{ ...part, id: 'a', submodelInstanceId: 'left' }, { ...part, id: 'b', x: 8, submodelInstanceId: 'right' }],
  });
  const project = createProject(repeated, [], 'import');
  const version = currentVersion(project);
  const explained = indexInstructions(project, version);
  expect(explained.steps.flatMap(step => step.groups ?? []).some(label => label.includes('模块 ×2'))).toBe(true);
  expect(explained.steps.flatMap(step => step.cards.flatMap(card => card.ids))).toEqual(['a', 'b']);
  const next = revise(project, { instruction: saveStepSettings(version.instruction!, ['b'], { ...defaultStepSettings, tip: '沿右侧装入。' }) });
  expect(indexInstructions(next, currentVersion(next)).steps.flatMap(step => step.groups ?? []).some(label => label.includes('模块 ×2'))).toBe(false);
});
