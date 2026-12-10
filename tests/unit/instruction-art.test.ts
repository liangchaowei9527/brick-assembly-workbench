import { expect, test, vi } from 'vitest';
import { drawAssembly, drawTopView } from '../../src/pilot/instructionArt';
import { cellKey, footprint, type IllustrationStep } from '../../src/pilot/instructionData';
import { defaultStepSettings, type StepSettings } from '../../src/pilot/instructionSettings';
import { solid } from '../../src/pilot/instructionProjection';
import type { PilotPart } from '../../src/pilot/model';

test('projects plate-height bodies and tiles without drawing studs', () => {
  const tile: PilotPart = {
    id: 'tile', type: 'tile-1x2', color: 'Y', sourcePart: '3069b.dat', sourceColor: '14',
    x: .5, y: 1, z: -2.5, height: 1, rotation: 0,
  };
  const context = {
    beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), closePath: vi.fn(),
    fill: vi.fn(), stroke: vi.fn(), ellipse: vi.fn(),
  };
  expect(solid(tile, 'front')).toMatchObject({ l: .5, r: 2.5, b: -2.5, f: -1.5, low: .4, high: .8 });
  drawAssembly(context as unknown as CanvasRenderingContext2D, [tile], new Set([tile.id]),
    { x: 0, y: 0, w: 560, h: 360 }, 'front');
  expect(context.fill).toHaveBeenCalled();
  expect(context.ellipse).not.toHaveBeenCalled();
});

test('shows the prior silhouette of an irregular 3×2 part instead of a one-stud square', () => {
  const part: PilotPart = { id: 'cover', type: '1x1', color: 'Y', sourcePart: '3005', sourceColor: '14',
    x: 1, y: 2, z: 0, height: 3, rotation: 0 };
  const special: PilotPart = { ...part, id: 'special', type: 'placeholder', size: [3, 2, 2], height: 2, y: 0, x: 0, mesh: 'mesh-1' };
  const cells = footprint(part);
  const context = {
    strokeRect: vi.fn<(x: number, y: number, w: number, h: number) => void>(), fillRect: vi.fn(), setLineDash: vi.fn(),
    beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(),
    fillText: vi.fn(), strokeText: vi.fn(), save: vi.fn(), restore: vi.fn(),
  };
  drawTopView(context as unknown as CanvasRenderingContext2D, {
    index: 1, added: [part], visible: [special, part], prior: new Map([[cellKey(footprint(special)[0]), special]]),
    cards: [], notes: [], complex: true, focus: true, showLocal: true, settings: defaultStepSettings,
    placements: [{ part, cells, contacts: [], mode: 'uncertain' }],
  }, { x: 0, y: 0, w: 680, h: 700 });
  expect(context.strokeRect.mock.calls.some(([, , w, h]) => Math.abs(w / h - 1.5) < .01)).toBe(true);
});

test.each([
  ['front', 1, 1], ['side', -1, 1], ['back', -1, -1],
] as const)('diagonal overhang for a 2×4 brick reaches the proper corner in the %s view', (view: StepSettings['view'], dx, dy) => {
  const part: PilotPart = {
    id: 'top', type: '2x4', color: 'Y', sourcePart: '3001', sourceColor: 'yellow', x: 0, y: 1, z: 0, rotation: 0,
  };
  const cells = footprint(part);
  const step: IllustrationStep = {
    index: 1, added: [part], visible: [part], prior: new Map(), cards: [], notes: [], complex: false, focus: false, showLocal: true,
    settings: { ...defaultStepSettings, view },
    placements: [{ part, cells, contacts: [cells[0]], mode: 'vertical', extension: [1, 1] }],
  };
  const context = {
    strokeRect: vi.fn<(x: number, y: number, w: number, h: number) => void>(),
    lineTo: vi.fn<(x: number, y: number) => void>(),
    fillRect: vi.fn(), setLineDash: vi.fn(), beginPath: vi.fn(), arc: vi.fn(), fill: vi.fn(), stroke: vi.fn(),
    moveTo: vi.fn(), save: vi.fn(), strokeText: vi.fn(), fillText: vi.fn(), restore: vi.fn(),
  };
  drawTopView(context as unknown as CanvasRenderingContext2D, step, { x: 0, y: 0, w: 680, h: 700 });

  const [x, y, width, height] = context.strokeRect.mock.calls[0];
  const scale = Math.max(width + 4, height + 4) / 4;
  const [tipX, tipY] = context.lineTo.mock.calls[0];
  expect(tipX).toBeCloseTo(x + width / 2 + dx * ((width + 4) / 2 + scale * .1));
  expect(tipY).toBeCloseTo(y + height / 2 + dy * ((height + 4) / 2 + scale * .1));
});
