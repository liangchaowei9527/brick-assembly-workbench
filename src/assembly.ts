import { partRegistry, type PartSpec } from './pilot/partRegistry';

export const palette = {
  R: { name: '红色', hex: '#d44c2c' },
  Y: { name: '黄色', hex: '#f4bf34' },
  O: { name: '橙色', hex: '#ed8619' },
  B: { name: '蓝色', hex: '#2777c1' },
  C: { name: '浅蓝', hex: '#59acd1' },
  G: { name: '绿色', hex: '#359658' },
  W: { name: '白色', hex: '#f4ebdc' },
  K: { name: '黑色', hex: '#292631' },
  S: { name: '灰色', hex: '#8190a2' },
  N: { name: '棕色', hex: '#965331' },
  L: { name: '亮绿', hex: '#91c43d' },
  P: { name: '粉色', hex: '#e974b9' },
  V: { name: '紫色', hex: '#6749a8' },
} as const;

export const partNames = Object.fromEntries(Object.entries(partRegistry).map(([type, spec]) => [type, spec.name])) as Record<BrickType, string>;

export type Color = keyof typeof palette;
export type BrickType = keyof typeof partRegistry;
export type PlanarRotation = 0 | 90 | 180 | 270;
export type RotationMatrix = readonly [number, number, number, number, number, number, number, number, number];
export type PartSize = readonly [width: number, height: number, depth: number];
export type PartMeshes = Readonly<Record<string, string>>;
export type Part = {
  id: string;
  type: BrickType;
  color: Color;
  x: number;
  y: number;
  z: number;
  rotation: PlanarRotation;
  // Height is also the discriminator for old scene parts whose y is still measured in brick layers.
  height?: number;
  matrix?: RotationMatrix;
  size?: PartSize;
  mesh?: string;
};
export const plateHeight = 0.4;
export const pilotBrickHeight = 1.2;
export const baseplateHeight = 0.25;
export type BillRow = Pick<Part, 'type' | 'color'> & { quantity: number };
export type StepMetadata = { bagIds?: string[]; submodelIds?: string[]; submodelInstanceIds?: string[]; sourceSteps?: number[] };
export type Assembly = {
  name: string;
  source: 'sample' | 'ai' | 'pilot';
  parts: Part[];
  meshes?: PartMeshes;
  steps: ({ index: number; partIds: string[] } & StepMetadata)[];
  billOfMaterials: BillRow[];
};

export function partSpec(part: Pick<Part, 'type' | 'height' | 'size'>): PartSpec {
  const spec = partRegistry[part.type];
  const size = part.type === 'placeholder' ? part.size : undefined;
  if (part.height === undefined && size === undefined) return spec;
  return { ...spec, width: size?.[0] ?? spec.width, height: part.height ?? size?.[1] ?? spec.height, depth: size?.[2] ?? spec.depth };
}

const planarRotations: Record<PlanarRotation, RotationMatrix> = {
  0: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  90: [0, 0, 1, 0, 1, 0, -1, 0, 0],
  180: [-1, 0, 0, 0, 1, 0, 0, 0, -1],
  270: [0, 0, -1, 0, 1, 0, 1, 0, 0],
};

export function partRotation(part: Pick<Part, 'rotation' | 'matrix'>): RotationMatrix {
  return part.matrix ?? planarRotations[part.rotation];
}

export function rotatedSize(spec: Pick<PartSpec, 'width' | 'height' | 'depth'>, matrix: RotationMatrix) {
  const { width, depth } = spec;
  const height = spec.height * plateHeight;
  return {
    width: Math.abs(matrix[0]) * width + Math.abs(matrix[1]) * height + Math.abs(matrix[2]) * depth,
    height: Math.abs(matrix[3]) * width + Math.abs(matrix[4]) * height + Math.abs(matrix[5]) * depth,
    depth: Math.abs(matrix[6]) * width + Math.abs(matrix[7]) * height + Math.abs(matrix[8]) * depth,
  };
}

export function partBounds(part: Part) {
  const spec = partSpec(part);
  const y = part.height !== undefined ? part.y * plateHeight : spec.kind === 'baseplate' ? -baseplateHeight : part.y * pilotBrickHeight;
  return { x: part.x, y, z: part.z, ...rotatedSize(spec, partRotation(part)) };
}

export function modelFloor(parts: readonly Part[]) {
  let floor = Infinity;
  for (const part of parts) {
    if (part.type !== 'placeholder' || part.mesh) floor = Math.min(floor, partBounds(part).y);
  }
  return Number.isFinite(floor) ? floor : parts.reduce((min, part) => Math.min(min, partBounds(part).y), parts.length ? Infinity : 0);
}

export function hasVerticalGrid(part: Pick<Part, 'rotation' | 'matrix'>) {
  const m = partRotation(part);
  const epsilon = 0.00001;
  return Math.abs(m[4] - 1) < epsilon && Math.abs(m[1]) < epsilon && Math.abs(m[7]) < epsilon
    && Math.min(Math.abs(m[0]), Math.abs(m[2])) < epsilon
    && Math.min(Math.abs(m[6]), Math.abs(m[8])) < epsilon;
}

export function dimensions(part: Part): [number, number] {
  const { width, depth } = partBounds(part);
  return [width, depth];
}

export function topStudFootprint(part: Part, bounds = partBounds(part)) {
  const spec = partSpec(part);
  if (!spec.studs || !hasVerticalGrid(part)) return undefined;
  if (spec.kind !== 'slope') return bounds;
  const matrix = partRotation(part);
  const shift = (spec.depth - 1) / 2;
  const width = Math.abs(matrix[0]) * spec.width + Math.abs(matrix[2]);
  const depth = Math.abs(matrix[6]) * spec.width + Math.abs(matrix[8]);
  return { ...bounds, width, depth,
    x: bounds.x + (bounds.width - width) / 2 + matrix[2] * shift,
    z: bounds.z + (bounds.depth - depth) / 2 + matrix[8] * shift };
}

export function hasStudAt(roof: ReturnType<typeof topStudFootprint>, x: number, z: number) {
  return roof !== undefined && x + .5 >= roof.x && x + .5 < roof.x + roof.width
    && z + .5 >= roof.z && z + .5 < roof.z + roof.depth;
}

export function indexSteps(model: Pick<Assembly, 'steps'>) {
  return new Map(model.steps.flatMap(step => step.partIds.map(id => [id, step.index] as const)));
}

export function partsForStep(model: Assembly, step: number): BillRow[] {
  const index = new Set(model.steps[step].partIds);
  const counts = new Map<string, number>();
  for (const part of model.parts) {
    if (!index.has(part.id)) continue;
    const key = part.type + part.color;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return model.billOfMaterials.flatMap(row => {
    const quantity = counts.get(row.type + row.color);
    return quantity ? [{ ...row, quantity }] : [];
  });
}
