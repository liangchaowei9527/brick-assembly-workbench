import { expect, test } from 'vitest';
import { partBounds } from '../../src/assembly';
import { generateSteps, inspect, parseCatalog, parseModel, previewAssembly } from '../../src/pilot/model';

const part = { id: 'brick', type: '1x1', sourcePart: '3005', sourceColor: '4', color: 'R', x: 40.5, y: 0, z: -30, rotation: 0 };
const plate = { ...part, id: 'plate', type: 'plate-1x1', sourcePart: '3024' };
const matched = (parts: typeof part[]) => parseCatalog(parts.map(({ sourcePart, sourceColor }) => ({
  sourcePart, sourceColor, companyPart: sourcePart, companyColor: sourceColor,
})));
const modelOf = (parts: unknown[]) => parseModel({ schemaVersion: 2, name: 'Plate 精度', parts });

test('supports a half-stud plate layout and checks actual plate and brick body heights', () => {
  const elevated = { ...part, y: 1 };
  const model = modelOf([elevated, plate]);
  expect(model.parts.map(item => item.height)).toEqual([3, 1]);
  expect(generateSteps(model)).toEqual([['plate'], ['brick']]);
  expect(inspect(model, [['plate'], ['brick']], matched([plate, elevated]))).toEqual([]);
  expect(inspect(model, [['brick'], ['plate']], matched([plate, elevated])).map(({ code }) => code))
    .toEqual(expect.arrayContaining(['order', 'path']));
});

test('places a supporting brick before its dependent within the same imported step', () => {
  const model = modelOf([
    { ...part, y: 1, sourceStep: 1, sourceOrder: 0 },
    { ...plate, sourceStep: 1, sourceOrder: 1 },
  ]);
  const steps = generateSteps(model);
  expect(steps).toEqual([['plate'], ['brick']]);
  expect(inspect(model, steps, matched([plate, part]))).toEqual([]);
});

test('accepts a translated model floor while still reporting a real gap above it', () => {
  const model = modelOf([{ ...plate, y: 15 }, { ...part, y: 16 }, { ...part, id: 'gap', y: 20 }]);
  expect(inspect(model, generateSteps(model), matched([plate, part])).filter(({ code }) => code === 'support'))
    .toEqual([expect.objectContaining({ partId: 'gap' })]);
});

test('smooth tiles cannot supply studs and an intersecting body is detected across different heights', () => {
  const tile = { ...plate, type: 'tile-1x1', sourcePart: '3070' };
  const elevated = { ...part, y: 1 };
  expect(inspect(modelOf([tile, elevated]), [['plate'], ['brick']], matched([tile, elevated])))
    .toContainEqual(expect.objectContaining({ code: 'support', severity: 'block', partId: 'brick' }));
  const intruding = { ...plate, id: 'intruder', y: 2 };
  expect(inspect(modelOf([part, intruding]), [['brick'], ['intruder']], matched([part, intruding])))
    .toContainEqual(expect.objectContaining({ code: 'overlap', severity: 'block', partId: 'intruder' }));
});

test('unregistered pieces and side-mounted matrices require review without fictitious path blockers', () => {
  const unusual = { ...part, id: 'axle', type: 'axle', sourcePart: 'axle', size: [2, 1, 1], y: 3 };
  const turned = { ...part, id: 'side', y: 8, matrix: [1, 0, 0, 0, 0, -1, 0, 1, 0] };
  const model = modelOf([part, unusual, turned]);
  expect(model.parts[1]).toMatchObject({ type: 'placeholder', insertion: 'manual', size: [2, 1, 1] });
  expect(model.parts[2].insertion).toBe('manual');
  expect(partBounds(model.parts[2]).height).toBeCloseTo(1);
  expect(partBounds(model.parts[2]).depth).toBeCloseTo(1.2);
  const issues = inspect(model, [['axle', 'side'], ['brick']], matched([part, unusual]));
  expect(issues.filter(({ code }) => code === 'path')).toEqual([]);
  expect(issues.filter(({ code }) => code === 'insertion').map(({ partId }) => partId)).toEqual(['axle', 'side']);
  expect(() => modelOf([{ ...turned, matrix: [1, 0, 0, 0, 2, 0, 0, 0, 1] }])).toThrow(/矩阵/);
});

test('generates bag and dependency ordered steps with metadata available to the assembly', () => {
  const model = parseModel({
    name: '分包模型', schemaVersion: 2,
    bags: [{ id: 'b1', name: '1 号袋' }, { id: 'b2', name: '2 号袋' }],
    submodels: [{ id: 'parent', name: '总成', dependencies: ['child'] }, { id: 'child', name: '子组件' }],
    parts: [
      { ...part, id: 'second', bagId: 'b2' },
      { ...part, id: 'parent', bagId: 'b1', submodelId: 'parent', sourceStep: 1 },
      { ...part, id: 'child', bagId: 'b1', submodelId: 'child', sourceStep: 1 },
    ],
  });
  const steps = generateSteps(model);
  expect(steps).toEqual([['child'], ['parent'], ['second']]);
  expect(previewAssembly(model, steps).steps[0]).toMatchObject({ bagIds: ['b1'], submodelIds: ['child'] });
});

test('checks 1,500 stones in 50 tall columns within an interactive time budget', () => {
  const parts = Array.from({ length: 1500 }, (_, index) => ({
    ...part, id: `brick-${index}`, x: (index % 50) * 2, y: Math.floor(index / 50) * 3, z: 0,
  }));
  const model = modelOf(parts);
  const catalog = matched([part]);
  const steps = generateSteps(model);
  const start = performance.now();
  const issues = inspect(model, steps, catalog);
  const elapsed = performance.now() - start;
  console.info(`M2 spatial check: ${elapsed.toFixed(1)} ms for ${parts.length} parts`);
  expect(issues).toHaveLength(49);
  expect(issues.every(issue => issue.code === 'island')).toBe(true);
  expect(elapsed).toBeLessThan(1000);
});
