import { expect, test } from 'vitest';
import { parseLDraw, parseLDrawWithLibrary } from '../../src/pilot/ldraw';
import { partBounds } from '../../src/assembly';
import { createBrickGeometry } from '../../src/brickGeometry';
import { generateSteps, parseModel } from '../../src/pilot/model';
import { makeLargeMpd } from '../fixtures/m2-ldraw';

const identity = '1 0 0 0 1 0 0 0 1';

test('resolves shared special-part geometry and preserves real offsets through rotated instances', async () => {
  const library = new Map([
    ['test.dat', `1 16 10 0 0 ${identity} s\\shape.dat`],
    ['s/shape.dat', '3 16 -10 0 -10 10 0 -10 10 8 10\n3 16 -10 0 -10 10 8 10 -10 8 10'],
  ]);
  const model = await parseLDrawWithLibrary(`1 4 40 -16 0 ${identity} test.dat
1 4 40 -16 0 0 0 1 0 1 0 -1 0 0 test.dat
1 4 100 -16 0 2 0 0 0 1 0 0 0 .5 test.dat`, 'shapes.ldr', async name => library.get(name));
  const [left, rotated, scaled] = model.parts;
  expect(left.mesh).toBeTruthy();
  expect(rotated.mesh).toBe(left.mesh);
  expect(scaled.mesh).toBeTruthy();
  expect(scaled.mesh).not.toBe(left.mesh);
  expect(Object.keys(model.meshes ?? {})).toHaveLength(2);
  expect(parseModel(JSON.parse(JSON.stringify(model)))).toEqual(model);
  expect(partBounds(left)).toEqual({ x: 2, y: .4, z: -.5, width: 1, height: .4, depth: 1 });
  expect(partBounds(rotated)).toMatchObject({ x: 1.5, z: -1 });
  expect(partBounds(scaled)).toMatchObject({ x: 5, width: 2, depth: .5 });
  const bricks = createBrickGeometry(model.meshes);
  try {
    const shape = bricks.get(left, 'pilot');
    expect(shape.placeholder).toBe(false);
    expect(shape.geometry.getAttribute('position').count).toBe(6);
  } finally {
    bricks.dispose();
  }
});

test('loads registered leaf geometry when an enclosing submodel scales it', async () => {
  const source = `0 FILE main.ldr\n1 16 40 -16 0 2 0 0 0 1 0 0 0 1 child.ldr\n0 FILE child.ldr\n1 4 0 0 0 ${identity} 3004.dat`;
  const model = await parseLDrawWithLibrary(source, 'scaled-parent.mpd', async part => part === '3004.dat'
    ? '3 16 -20 0 -10 20 0 -10 20 24 10\n3 16 -20 0 -10 20 24 10 -20 24 10' : undefined);
  expect(model.parts[0].mesh).toBeTruthy();
  expect(partBounds(model.parts[0])).toMatchObject({ x: 0, width: 4 });
});

test('keeps other parts when a single library member cannot be decoded', async () => {
  const source = `1 4 40 -16 0 ${identity} unavailable.dat\n1 4 80 -16 0 ${identity} available.dat`;
  const model = await parseLDrawWithLibrary(source, 'partial-library.ldr', async part => {
    if (part === 'unavailable.dat') throw new Error('Data decoding failed');
    return '3 16 -10 0 -10 10 0 -10 10 8 10';
  });
  expect(model.parts.map(part => Boolean(part.mesh))).toEqual([false, true]);
});

test('converts LDU, the top-face origin, and planar and side rotations', () => {
  const model = parseLDraw(`
0 !BAG 1
1 4 20 -24 20 ${identity} 3004.dat
0 STEP
1 14 20 -32 20 ${identity} 3023.dat
1 71 20 -32 20 0 0 -1 0 1 0 1 0 0 3069b.dat
1 15 40 -40 20 1 0 0 0 0 -1 0 1 0 3004.dat
1 7 10 0 10 ${identity} 3040b.dat`, '精度.ldr');
  expect(model).toMatchObject({ schemaVersion: 2, name: '精度', bags: [{ id: 'bag-1', name: '1号袋' }] });
  expect(model.parts).toMatchObject([
    { type: '1x2', color: 'R', sourcePart: '3004', sourceColor: '4', x: 0, y: 0, z: 0.5, height: 3, sourceStep: 1 },
    { type: 'plate-1x2', x: 0, y: 3, z: 0.5, height: 1, sourceStep: 2, bagId: 'bag-1' },
    { type: 'tile-1x2', x: 0.5, y: 3, z: 0, rotation: 270, matrix: [0, 0, -1, 0, 1, 0, 1, 0, 0] },
    { type: '1x2', x: 1, y: 3.75, z: 1, insertion: 'manual', matrix: [1, 0, 0, 0, 0, 1, 0, -1, 0] },
    { type: 'slope-1x2', x: 0, y: -3, z: -1 },
  ]);
});

test('preserves spaced child names and the 4-LDU body of a baseplate', () => {
  const model = parseLDraw(`0 FILE root.ldr
1 7 320 0 320 ${identity} 3811.dat
1 7 0 0 0 ${identity} two  spaces.ldr
0 FILE two  spaces.ldr
1 4 10 -24 10 ${identity} 3005.dat`);
  expect(model.parts[0]).toMatchObject({ type: 'baseplate-32x32', x: 0, y: -.5, z: 0, height: .5 });
  expect(model.submodels?.[0].name).toBe('two  spaces.ldr');
});

test('keeps a root placement before a child reference in the authored MPD sequence', () => {
  const model = parseLDraw(`0 FILE root.ldr
1 7 10 -8 10 ${identity} 3024.dat
0 STEP
1 7 10 -8 10 ${identity} child.ldr
0 FILE child.ldr
1 4 0 -24 0 ${identity} 3005.dat`);
  expect(generateSteps(model)).toEqual([['part-1'], ['part-2']]);
});

test('expands nested mixed-case MPD references and respects color and bag inheritance', () => {
  const model = parseLDraw(`Unrelated content before the first MPD block
0 FILE main.ldr
0 !BAG 1
1 4 0 -8 0 ${identity} MY Component.ldr
0 STEP
0 !BAG 2
1 1 80 -8 0 0 0 -1 0 1 0 1 0 0 my component.ldr
0 FILE My Component.ldr
1 16 20 0 0 ${identity} nested.ldr
0 FILE nested.ldr
1 16 0 0 0 ${identity} 3024.dat
0 STEP
1 14 0 -8 0 ${identity} 3070a.dat
0 NOFILE
1 ignore trailing text
`, 'main.mpd');
  expect(model.parts.map(part => [part.sourcePart, part.sourceColor, part.x, part.y, part.z, part.bagId, part.sourceStep])).toEqual([
    ['3024', '4', 0.5, 0, -0.5, 'bag-1', 1], ['3070a', '14', 0.5, 1, -0.5, 'bag-1', 2],
    ['3024', '1', 3.5, 0, 0.5, 'bag-2', 1], ['3070a', '14', 3.5, 1, 0.5, 'bag-2', 2],
  ]);
  expect(model.submodels).toEqual([
    { id: 'sub-1', name: 'My Component.ldr', dependencies: ['sub-2'] }, { id: 'sub-2', name: 'nested.ldr' },
  ]);
  expect(model.submodelInstances).toEqual([
    { id: 'instance-1', submodelId: 'sub-1', bagId: 'bag-1' },
    { id: 'instance-2', submodelId: 'sub-2', parentId: 'instance-1', bagId: 'bag-1' },
    { id: 'instance-3', submodelId: 'sub-1', bagId: 'bag-2' },
    { id: 'instance-4', submodelId: 'sub-2', parentId: 'instance-3', bagId: 'bag-2' },
  ]);
  expect(new Set(model.parts.map(part => part.id)).size).toBe(4);
});

test('uses embedded geometry and safely falls back to manual boxes', () => {
  const model = parseLDraw(`0 FILE model.ldr
1 16 10 -8 0 ${identity} A Weird.dat
1 16 40 -8 0 ${identity} unknown.dat
1 71 100 -16 0 2 0 0 0 2 0 0 0 1 3024.dat
0 FILE A Weird.dat
4 16 -10 0 -10 -10 16 10 30 16 10 30 0 -10
`);
  expect(model.parts).toMatchObject([
    { type: 'placeholder', sourcePart: 'A Weird', insertion: 'manual', size: [2, 2, 1], x: 0, y: -1, z: -0.5 },
    { type: 'placeholder', sourcePart: 'unknown', insertion: 'manual', size: [1, 3, 1], x: 1.5, y: -2, z: -0.5 },
    { type: 'placeholder', sourcePart: '3024', insertion: 'manual', size: [2, 2, 1], x: 4, y: 0, z: -0.5 },
  ]);
});

test('rejects malformed lines, empty inputs, cycles, and unresolved submodel references clearly', () => {
  expect(() => parseLDraw('0 FILE empty.ldr\n0 NOFILE')).toThrow(/没有可导入/);
  expect(() => parseLDraw('broken')).toThrow(/第 1 行/);
  expect(() => parseLDraw(`1 4 NaN 0 0 ${identity} 3024.dat`)).toThrow(/第 1 行.*坐标/);
  expect(() => parseLDraw(`1 4 0 0 0 ${identity} missing.ldr`)).toThrow(/第 1 行.*找不到.*missing/);
  expect(() => parseLDraw(`0 FILE a.ldr\n1 4 0 0 0 ${identity} b.ldr\n0 FILE b.ldr\n1 16 0 0 0 ${identity} a.ldr`)).toThrow(/循环引用/);
});

test('imports a repeatable 1,536-piece mixed MPD', () => {
  const start = performance.now();
  const model = parseLDraw(makeLargeMpd(), 'm2-large.mpd');
  const elapsed = performance.now() - start;
  console.info(`M2 fixture LDraw import: ${elapsed.toFixed(1)} ms for ${model.parts.length} parts`);
  expect(model.parts).toHaveLength(1536);
  expect(new Set(model.parts.map(part => part.type))).toEqual(new Set(['2x4', 'plate-2x4', 'tile-1x2', 'placeholder']));
  expect(model.submodelInstances).toHaveLength(384);
});
