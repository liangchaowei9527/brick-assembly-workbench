import {
  baseplateHeight, hasVerticalGrid, modelFloor, palette, partBounds, partSpec, plateHeight, topStudFootprint,
  type Assembly, type Part, type PartMeshes, type PartSize, type PlanarRotation, type RotationMatrix, type StepMetadata,
} from '../assembly';
import { partRegistry } from './partRegistry';
import { SpatialHash, epsilon, sharesFootprint } from './spatialIndex';

export type PilotPart = Part & {
  sourcePart: string; sourceColor: string; insertion?: 'manual' | 'vertical';
  bagId?: string; submodelId?: string; submodelInstanceId?: string; sourceStep?: number; sourceOrder?: number;
};
type NamedGroup = { id: string; name: string };
export type Bag = NamedGroup;
export type Submodel = NamedGroup & { dependencies?: string[] };
export type SubmodelInstance = { id: string; submodelId: string; parentId?: string; bagId?: string };
export type PilotModel = {
  schemaVersion: 1 | 2; name: string; sourceNote?: string; parts: PilotPart[];
  bags?: Bag[]; submodels?: Submodel[]; submodelInstances?: SubmodelInstance[];
  meshes?: PartMeshes;
};
export type CatalogEntry = { sourcePart: string; sourceColor: string; companyPart: string; companyColor: string };
export type Steps = string[][];
export type Issue = { id: string; code: string; severity: 'block' | 'review'; partId: string; step?: number; message: string };
export type BillLine = {
  companyPart: string; companyColor: string; status: 'matched' | 'unmapped' | 'ambiguous';
  sourcePart: string; sourceColor: string; ids: string[];
};

export const modelPartLimit = 5000;
export const catalogLimit = 20000;
const coordinateLimit = 4096;
const maximumPartHeight = 320;
export const meshStringLimit = 720_000;
export const modelMeshLimit = 12 * 1024 * 1024;

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function field(value: unknown, maximum = 40): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maximum
    // eslint-disable-next-line no-control-regex -- Control characters are forbidden in import fields.
    && value === value.trim() && !/[\x00-\x1f\x7f]/.test(value);
}

function numberIn(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && value >= min && value <= max;
}

function readMatrix(value: unknown, location: string): RotationMatrix | undefined {
  if (value === undefined) return undefined;
  const tolerance = 0.002;
  if (Array.isArray(value) && value.length === 9 && value.every(entry => numberIn(entry, -1 - tolerance, 1 + tolerance))) {
    const [a, b, c, d, e, f, g, h, i] = value as number[];
    const dot = (left: number, right: number) => value[left] * value[right]
      + value[left + 1] * value[right + 1] + value[left + 2] * value[right + 2];
    if ([dot(0, 0) - 1, dot(3, 3) - 1, dot(6, 6) - 1, a * d + b * e + c * f, a * g + b * h + c * i, d * g + e * h + f * i]
      .every(error => Math.abs(error) <= tolerance)) {
      return [a, b, c, d, e, f, g, h, i];
    }
  }
  throw new Error(`${location}的 matrix 需为按行排列的 3×3 正交旋转矩阵。`);
}

function readSize(value: unknown, location: string): PartSize | undefined {
  if (value === undefined) return undefined;
  if (Array.isArray(value) && value.length === 3 && numberIn(value[0], 0.05, 128)
    && numberIn(value[1], 0.125, maximumPartHeight) && numberIn(value[2], 0.05, 128)) {
    return [value[0], value[1], value[2]];
  }
  throw new Error(`${location}的 size 需为有效的 [宽度, 高度, 深度]。`);
}

function metadataRecords(value: unknown, label: string): (Record<string, unknown> & { id: string })[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > modelPartLimit) throw new Error(`${label}需为有效的数组。`);
  const ids = new Set<string>();
  return value.map((entry: unknown) => {
    if (!record(entry) || !field(entry.id, 80) || ids.has(entry.id)) {
      throw new Error(`${label}包含无效或重复的 ID。`);
    }
    ids.add(entry.id);
    return { ...entry, id: entry.id };
  });
}

function orderedDefinitions<T extends { id: string }>(items: T[], prerequisites: (item: T) => readonly string[]) {
  const dependents = new Map(items.map(item => [item.id, [] as T[]]));
  const remaining = new Map<string, number>();
  const sorted: T[] = [];
  for (const item of items) {
    const required = new Set(prerequisites(item));
    remaining.set(item.id, required.size);
    if (!required.size) sorted.push(item);
    for (const id of required) {
      const list = dependents.get(id);
      if (!list) throw new Error(`子模型依赖引用了未知的 ID（${id}）。`);
      list.push(item);
    }
  }
  for (let cursor = 0; cursor < sorted.length; cursor++) {
    for (const item of dependents.get(sorted[cursor].id)!) {
      const count = remaining.get(item.id)! - 1;
      remaining.set(item.id, count);
      if (count === 0) sorted.push(item);
    }
  }
  if (sorted.length !== items.length) throw new Error('子模型依赖不能形成循环。');
  return sorted;
}

function readModelMetadata(data: Record<string, unknown>) {
  const bags: Bag[] | undefined = metadataRecords(data.bags, '分包')?.map(({ id, name }) => {
    if (!field(name, 60)) throw new Error(`分包 ${id} 需要名称。`);
    return { id, name };
  });
  const submodels: Submodel[] | undefined = metadataRecords(data.submodels, '子模型')?.map(({ id, name, dependencies }) => {
    if (!field(name, 255)) throw new Error(`子模型 ${id} 需要名称。`);
    if (dependencies === undefined) return { id, name };
    if (!Array.isArray(dependencies) || dependencies.length > modelPartLimit || !dependencies.every(value => field(value, 80))) {
      throw new Error(`子模型 ${id} 的依赖无效。`);
    }
    return { id, name, dependencies };
  });
  const bagIds = new Set(bags?.map(bag => bag.id));
  const submodelIds = new Set(submodels?.map(submodel => submodel.id));
  const submodelInstances: SubmodelInstance[] | undefined = metadataRecords(data.submodelInstances, '子模型实例')?.map(
    ({ id, submodelId, parentId, bagId }) => {
      if (!field(submodelId, 80) || !submodelIds.has(submodelId)
        || (parentId !== undefined && !field(parentId, 80))
        || (bagId !== undefined && (!field(bagId, 80) || !bagIds.has(bagId)))) {
        throw new Error(`子模型实例 ${id} 的引用无效。`);
      }
      return { id, submodelId, ...(parentId === undefined ? {} : { parentId }), ...(bagId === undefined ? {} : { bagId }) };
    },
  );
  orderedDefinitions(submodels ?? [], item => item.dependencies ?? []);
  orderedDefinitions(submodelInstances ?? [], item => item.parentId ? [item.parentId] : []);
  return { bags, bagIds, submodels, submodelIds, submodelInstances };
}

export function parseModel(data: unknown): PilotModel & { schemaVersion: 2 } {
  if (!record(data) || (data.schemaVersion !== 1 && data.schemaVersion !== 2) || !field(data.name, 60)) {
    throw new Error('导入文件需要 schemaVersion: 1 或 2，以及 1–60 字的项目名 name。');
  }
  if (!Array.isArray(data.parts) || data.parts.length < 1 || data.parts.length > modelPartLimit) {
    throw new Error(`parts 需要包含 1–${modelPartLimit} 个逐件实例。仅有总 BOM 时，请补充每件的位置 x/y/z 和朝向 rotation。`);
  }
  if (data.sourceNote !== undefined && !field(data.sourceNote, 180)) throw new Error('sourceNote 最多 180 字。');
  const legacy = data.schemaVersion === 1;
  const { bags, submodels, submodelInstances, bagIds, submodelIds } = readModelMetadata(data);
  const instances = new Map(submodelInstances?.map(instance => [instance.id, instance]));
  const meshes: Record<string, string> = {};
  if (data.meshes !== undefined) {
    if (legacy || !record(data.meshes) || Object.keys(data.meshes).length > modelPartLimit) throw new Error('零件几何库格式无效。');
    let total = 0;
    for (const [key, value] of Object.entries(data.meshes)) {
      if (!/^mesh-\d+$/.test(key) || typeof value !== 'string' || !value.length || value.length % 24
        || value.length > meshStringLimit || (total += value.length) > modelMeshLimit || /[^A-Za-z0-9+/]/.test(value)) {
        throw new Error('零件几何无效或超出大小限制。');
      }
      meshes[key] = value;
    }
  }
  const seen = new Set<string>();
  const parts = data.parts.map((item: unknown, index): PilotPart => {
    const location = `第 ${index + 1} 件${record(item) && typeof item.id === 'string' ? `（${item.id.slice(0, 40)}）` : ''}`;
    if (!record(item) || !field(item.id, 80) || !field(item.sourcePart, 255) || !field(item.sourceColor, 255)) {
      throw new Error(`${location}需要 id、sourcePart、sourceColor、位置 x/y/z 和朝向 rotation。`);
    }
    const { id, sourcePart, sourceColor, color, x, y, z, rotation, insertion, bagId, submodelId, submodelInstanceId, sourceStep, sourceOrder, mesh } = item;
    if (seen.has(id)) throw new Error(`${location}的实例 ID 重复。`);
    if (!field(item.type, 255) || (legacy && !Object.hasOwn(partRegistry, item.type))
      || typeof color !== 'string' || !Object.hasOwn(palette, color)) {
      throw new Error(`${location}的砖型 type 或预览颜色 color 超出支持范围。`);
    }
    const type = Object.hasOwn(partRegistry, item.type) ? item.type as Part['type'] : 'placeholder';
    const yLimit = legacy ? coordinateLimit / 3 : coordinateLimit;
    if (!numberIn(x, -coordinateLimit, coordinateLimit) || !numberIn(z, -coordinateLimit, coordinateLimit)
      || !numberIn(y, -yLimit, yLimit) || (legacy && (!Number.isInteger(y) || (type === 'baseplate' && y !== -1)))) {
      throw new Error(`${location}的位置 x/y/z 无效。请使用范围内的数值，旧格式高度 y 需为整数层。`);
    }
    const matrix = readMatrix(item.matrix, location);
    if (rotation !== 0 && rotation !== 90 && rotation !== 180 && rotation !== 270 && !(rotation === undefined && matrix)) {
      throw new Error(`${location}的朝向需提供 0、90、180、270 度的 rotation 或 3×3 matrix。`);
    }
    if (insertion !== undefined && insertion !== 'manual' && insertion !== 'vertical') {
      throw new Error(`${location}的装入方式 insertion 需为 vertical 或 manual。`);
    }
    const size = type === 'placeholder' ? readSize(item.size, location) : undefined;
    if (mesh !== undefined && (typeof mesh !== 'string' || !Object.hasOwn(meshes, mesh) || !size)) {
      throw new Error(`${location}的零件几何引用或尺寸无效。`);
    }
    if (item.height !== undefined && !numberIn(item.height, 0.125, maximumPartHeight)) {
      throw new Error(`${location}的 height 需为有效的 plate 高度。`);
    }
    if ((bagId !== undefined && (!field(bagId, 80) || !bagIds.has(bagId)))
      || (submodelId !== undefined && (!field(submodelId, 80) || !submodelIds.has(submodelId)))
      || (submodelInstanceId !== undefined && (!field(submodelInstanceId, 80) || !instances.has(submodelInstanceId)))
      || (sourceStep !== undefined && (!numberIn(sourceStep, 0, Number.MAX_SAFE_INTEGER) || !Number.isInteger(sourceStep)))
      || (sourceOrder !== undefined && (!numberIn(sourceOrder, 0, Number.MAX_SAFE_INTEGER) || !Number.isInteger(sourceOrder)))) {
      throw new Error(`${location}的分包、子模型或源步骤引用无效。`);
    }
    const instance = submodelInstanceId === undefined ? undefined : instances.get(submodelInstanceId);
    if (submodelId !== undefined && instance && submodelId !== instance.submodelId) {
      throw new Error(`${location}的子模型与子模型实例不一致。`);
    }
    const group = submodelId ?? instance?.submodelId;
    const bag = bagId ?? instance?.bagId;
    const height = !legacy && typeof item.height === 'number' ? item.height : partSpec({ type, size }).height;
    const convertedY = !legacy ? y : type === 'baseplate' ? -baseplateHeight / plateHeight : y * 3;
    const orientation = (rotation ?? 0) as PlanarRotation;
    const manual = type === 'placeholder' || !hasVerticalGrid({ rotation: orientation, matrix }) || insertion === 'manual';
    seen.add(id);
    return {
      id, sourcePart, sourceColor, type, color: color as Part['color'], x, y: convertedY, z, height, rotation: orientation,
      ...(typeof mesh === 'string' ? { mesh } : {}),
      ...(matrix === undefined ? {} : { matrix }), ...(size === undefined ? {} : { size }),
      ...(manual ? { insertion: 'manual' } : insertion === undefined ? {} : { insertion }),
      ...(bag === undefined ? {} : { bagId: bag }), ...(group === undefined ? {} : { submodelId: group }),
      ...(submodelInstanceId === undefined ? {} : { submodelInstanceId }), ...(sourceStep === undefined ? {} : { sourceStep }),
      ...(sourceOrder === undefined ? {} : { sourceOrder }),
    };
  });
  return {
    schemaVersion: 2, name: data.name, sourceNote: data.sourceNote, parts,
    ...(bags === undefined ? {} : { bags }), ...(submodels === undefined ? {} : { submodels }),
    ...(submodelInstances === undefined ? {} : { submodelInstances }),
    ...(Object.keys(meshes).length ? { meshes } : {}),
  };
}

export function parseCatalog(data: unknown): CatalogEntry[] {
  if (!Array.isArray(data) || data.length > catalogLimit) throw new Error(`料号目录需要 JSON 数组，最多 ${catalogLimit} 条映射。`);
  return data.map((item: unknown, index) => {
    if (!record(item) || !field(item.sourcePart, 255) || !field(item.sourceColor, 255) || !field(item.companyPart) || !field(item.companyColor)) {
      throw new Error(`目录第 ${index + 1} 条需要 sourcePart、sourceColor（最多 255 字）及 companyPart、companyColor（最多 40 字）。`);
    }
    const { sourcePart, sourceColor, companyPart, companyColor } = item;
    return { sourcePart, sourceColor, companyPart, companyColor };
  });
}

export function sourceKey(part: Pick<PilotPart, 'sourcePart' | 'sourceColor'>) {
  return JSON.stringify([part.sourcePart, part.sourceColor]);
}

export function matchCatalog(catalog: CatalogEntry[]) {
  const index = new Map<string, CatalogEntry[]>();
  const seen = new Set<string>();
  for (const entry of catalog) {
    const key = sourceKey(entry);
    const mapping = JSON.stringify([key, entry.companyPart, entry.companyColor]);
    if (seen.has(mapping)) continue;
    seen.add(mapping);
    const matches = index.get(key) ?? [];
    matches.push(entry);
    index.set(key, matches);
  }
  return index;
}

export function bill(parts: PilotPart[], catalog: CatalogEntry[]): BillLine[] {
  const mappings = matchCatalog(catalog);
  const rows = new Map<string, BillLine>();
  for (const part of parts) {
    const entries = mappings.get(sourceKey(part)) ?? [];
    const match = entries.length === 1 ? entries[0] : undefined;
    const status = match ? 'matched' : entries.length ? 'ambiguous' : 'unmapped';
    const key = match ? JSON.stringify([status, match.companyPart, match.companyColor]) : sourceKey(part);
    const row = rows.get(key) ?? {
      companyPart: match?.companyPart ?? '', companyColor: match?.companyColor ?? '',
      sourcePart: match ? '' : part.sourcePart, sourceColor: match ? '' : part.sourceColor, status, ids: [],
    };
    row.ids.push(part.id);
    rows.set(key, row);
  }
  return [...rows.values()];
}

export function generateSteps(model: PilotModel): Steps {
  const ranks = (values: { id: string }[]) => new Map(values.map(({ id }, rank) => [id, rank]));
  const bagOrder = ranks(model.bags ?? []);
  const definitionOrder = ranks(orderedDefinitions(model.submodels ?? [], item => item.dependencies ?? []));
  const instances = model.submodelInstances ?? [];
  const children = new Map<string, string[]>();
  for (const { id, parentId } of instances) {
    if (!parentId) continue;
    const group = children.get(parentId) ?? [];
    group.push(id);
    children.set(parentId, group);
  }
  const instanceOrder = ranks(orderedDefinitions(instances, item => children.get(item.id) ?? []));
  const bag = (part: PilotPart) => bagOrder.get(part.bagId ?? '') ?? bagOrder.size;
  const component = (part: PilotPart) => instanceOrder.get(part.submodelInstanceId ?? '')
    ?? instanceOrder.size + (definitionOrder.get(part.submodelId ?? '') ?? definitionOrder.size);
  const sourceStep = (part: PilotPart) => part.sourceStep ?? 0;
  const order = new Map(model.parts.map((part, index) => [part.id, index]));
  const authored = model.parts.every(part => part.sourceOrder !== undefined);
  const sorted = [...model.parts].sort((a, b) => bag(a) - bag(b) || (authored ? a.sourceOrder! - b.sourceOrder!
    : component(a) - component(b) || sourceStep(a) - sourceStep(b) || (a.sourceStep !== undefined && b.sourceStep !== undefined
      ? order.get(a.id)! - order.get(b.id)! : a.y - b.y || a.z - b.z || a.x - b.x || (a.id < b.id ? -1 : 1))));
  const runs: PilotPart[][] = [];
  let previousKey = '';
  for (const part of sorted) {
    const key = JSON.stringify([bag(part), component(part), part.sourceStep ?? null, part.sourceStep === undefined ? part.y : null]);
    if (previousKey !== key) {
      runs.push([]);
      previousKey = key;
    }
    runs.at(-1)!.push(part);
  }

  const supports = supportLinks(model);
  const installed = new Set<string>();
  const steps: Steps = [];
  for (const run of runs) {
    const rank = new Map(run.map(({ id }, index) => [id, index]));
    if (run.some(({ id }) => {
      const links = supports.get(id)!;
      return links.some(other => (rank.get(other) ?? -1) > rank.get(id)!)
        && !links.some(other => installed.has(other) || (rank.get(other) ?? Infinity) < rank.get(id)!);
    })) run.sort((a, b) => a.y - b.y);

    let group: PilotPart[] = [];
    function finishStep() {
      if (!group.length) return;
      const ids = group.map(part => part.id);
      steps.push(ids);
      for (const id of ids) installed.add(id);
      group = [];
    }
    for (const part of run) {
      const links = supports.get(part.id)!;
      const needsEarlierStep = group.some(other => links.includes(other.id)) && !links.some(id => installed.has(id));
      const far = model.parts.length >= 80 && group.length && group.every(other => {
        const a = partBounds(part), b = partBounds(other);
        return Math.max(a.x - b.x - b.width, b.x - a.x - a.width, a.z - b.z - b.depth, b.z - a.z - a.depth) > 8;
      });
      if (group.length === 4 || needsEarlierStep || far) finishStep();
      group.push(part);
    }
    finishStep();
  }
  return steps;
}

type StepAction = { type: 'split' | 'merge'; step: number }
  | { type: 'reorder'; from: number; to: number }
  | { type: 'move'; id: string; from: number; to: number };

export function editSteps(steps: Steps, action: StepAction): Steps {
  const next = steps.map(ids => [...ids]);
  switch (action.type) {
    case 'split': {
      const ids = next[action.step];
      if (!ids || ids.length < 2) return steps;
      next.splice(action.step + 1, 0, ids.splice(Math.ceil(ids.length / 2)));
      return next;
    }
    case 'merge':
      if (!next[action.step] || !next[action.step + 1]) return steps;
      next[action.step].push(...next.splice(action.step + 1, 1)[0]);
      return next;
    case 'reorder':
      if (!next[action.from] || !next[action.to] || action.from === action.to) return steps;
      next.splice(action.to, 0, next.splice(action.from, 1)[0]);
      return next;
    case 'move':
      if (!next[action.from]?.includes(action.id) || !next[action.to] || action.from === action.to) return steps;
      next[action.from].splice(next[action.from].indexOf(action.id), 1);
      next[action.to].push(action.id);
      return next.filter(ids => ids.length > 0);
  }
}

function geometry(part: PilotPart, order: number) {
  const bounds = partBounds(part);
  const spec = partSpec(part);
  const imprecise = spec.kind === 'placeholder' || !hasVerticalGrid(part);
  const slope = spec.kind === 'slope';
  return { ...bounds, part, roof: topStudFootprint(part, bounds), order, imprecise, slope, base: spec.kind === 'baseplate' };
}

type Solid = ReturnType<typeof geometry>;

function isSupport(shape: Solid, other: Solid) {
  return !shape.imprecise && !other.imprecise && other.roof !== undefined
    && Math.abs(other.y + other.height - shape.y) <= epsilon && sharesFootprint(shape, other.roof);
}

export function supportLinks(model: PilotModel) {
  const solids = model.parts.map(part => geometry(part, Infinity));
  const index = new SpatialHash(solids);
  return new Map(solids.map(shape => [shape.part.id,
    Array.from(index.contacts(shape)).filter(other => isSupport(shape, other)).map(other => other.part.id)]));
}

export function inspect(model: PilotModel, steps: Steps, catalog: CatalogEntry[]): Issue[] {
  const issues: Issue[] = [];
  const assignment = new Map<string, { step: number; rank: number }>();
  const known = new Set(model.parts.map(part => part.id));
  const mappings = matchCatalog(catalog);
  const adjacency = new Map(model.parts.map(part => [part.id, [] as string[]]));

  function report(code: string, partId: string, message: string, related = '', severity: Issue['severity'] = 'block', step = assignment.get(partId)?.step) {
    issues.push({ id: JSON.stringify([code, partId, related]), code, partId, step, severity, message });
  }

  steps.forEach((ids, step) => ids.forEach((id, order) => {
    if (!known.has(id)) report('unknown', id, '步骤中引用了未知实例。', `${step}.${order}`, 'block', step);
    else if (assignment.has(id)) report('duplicate', id, '实例重复分配到步骤。', `${step}.${order}`, 'block', step);
    else assignment.set(id, { step, rank: assignment.size });
  }));

  const solids = model.parts.map(part => geometry(part, assignment.get(part.id)?.rank ?? Infinity));
  const hash = new SpatialHash(solids);
  const hasBase = solids.some(shape => shape.base);
  const floor = modelFloor(model.parts);
  for (const shape of solids) {
    const { part, imprecise } = shape;
    const current = assignment.get(part.id);
    const manual = imprecise || part.insertion === 'manual';
    if (!current) report('missing', part.id, '实例未分配到步骤。');
    const matches = mappings.get(sourceKey(part)) ?? [];
    if (matches.length === 0) report('unmapped', part.id, '未匹配企业料号和色号。');
    if (matches.length > 1) report('ambiguous', part.id, '原始料号和颜色对应多组企业映射。');
    if (manual) report('insertion', part.id, '装入方式需要人工确认。', '', 'review');

    const supports = [];
    let uncertainSupport = false;
    let collisionBlocks = 0;
    let collisionReviews = 0;
    for (const other of hash.contacts(shape)) {
      if (other === shape || !sharesFootprint(shape, other)) continue;
      const otherId = other.part.id;
      const top = other.y + other.height;
      const overlaps = top > shape.y + epsilon && other.y < shape.y + shape.height - epsilon;
      if (overlaps && otherId < part.id && !imprecise && !other.imprecise) {
        const approximate = shape.slope || other.slope;
        if (approximate ? collisionReviews++ < 8 : collisionBlocks++ < 8) {
          report('overlap', part.id, approximate ? `请人工确认与 ${otherId} 的包围盒重叠。` : `与 ${otherId} 的砖体占位重叠。`,
            otherId, approximate ? 'review' : 'block');
        }
      }
      const touches = Math.abs(top - shape.y) <= epsilon;
      if (isSupport(shape, other)) {
        supports.push(otherId);
        adjacency.get(part.id)!.push(otherId);
        adjacency.get(otherId)!.push(part.id);
      } else if (other.imprecise && (touches || overlaps && other.y <= shape.y + epsilon)) {
        uncertainSupport = true;
      }
    }

    if (!manual && current) {
      let pathBlocks = 0;
      let pathReviews = 0;
      for (const other of hash.abovePlaced(shape)) {
        if (other.imprecise || !sharesFootprint(shape, other)) continue;
        if (other.slope ? pathReviews++ >= 8 : pathBlocks++ >= 8) continue;
        const otherId = other.part.id;
        report('path', part.id, other.slope ? `请人工确认 ${otherId} 是否阻挡装入路径。`
          : `已安装的 ${otherId} 挡住从上方垂直装入的路径。`, otherId, other.slope ? 'review' : 'block');
        if (pathBlocks >= 8 && pathReviews >= 8) break;
      }
    }

    const needsSupport = shape.y > floor + epsilon || (hasBase && !shape.base);
    if (needsSupport && supports.length === 0) {
      const review = manual || uncertainSupport;
      report('support', part.id, review
        ? '缺少可识别的下方连接，请记录人工连接判断。' : '下方没有可连接的凸点。', '', review ? 'review' : 'block');
    } else if (!manual && supports.length && current && !supports.some(otherId => {
      const placed = assignment.get(otherId);
      return placed && placed.step < current.step;
    })) {
      report('order', part.id, '至少一件下方连接件必须在前一步骤先安装。');
    }
  }

  const connected = new Set<string>();
  let firstComponent = true;
  for (const part of model.parts) {
    if (connected.has(part.id)) continue;
    if (!firstComponent) report('island', part.id, '该组件与其他组件之间没有已识别的凸点连接。', '', 'review');
    firstComponent = false;
    const pending = [part.id];
    while (pending.length) {
      const id = pending.pop()!;
      if (connected.has(id)) continue;
      connected.add(id);
      for (const neighbor of adjacency.get(id)!) if (!connected.has(neighbor)) pending.push(neighbor);
    }
  }
  return issues.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'block' ? -1 : 1)
    || (a.step ?? steps.length) - (b.step ?? steps.length));
}

export function previewAssembly(model: PilotModel, steps: Steps): Assembly {
  const rows = new Map<string, Assembly['billOfMaterials'][number]>();
  const byId = new Map(model.parts.map(part => [part.id, part]));
  for (const { type, color } of model.parts) {
    const key = type + ':' + color;
    const row = rows.get(key) ?? { type, color, quantity: 0 };
    row.quantity += 1;
    rows.set(key, row);
  }
  return {
    name: model.name, source: 'pilot', parts: model.parts,
    ...(model.meshes && { meshes: model.meshes }),
    steps: steps.map((partIds, index) => {
      const parts = partIds.flatMap(id => byId.has(id) ? [byId.get(id)!] : []);
      const list = <K extends keyof PilotPart>(key: K) => [...new Set(parts.map(part => part[key]).filter(value => value !== undefined))];
      const bagIds = list('bagId'), submodelIds = list('submodelId'), submodelInstanceIds = list('submodelInstanceId'), sourceSteps = list('sourceStep');
      const metadata: StepMetadata = {
        ...(bagIds.length && { bagIds }), ...(submodelIds.length && { submodelIds }),
        ...(submodelInstanceIds.length && { submodelInstanceIds }), ...(sourceSteps.length && { sourceSteps }),
      };
      return { index, partIds, ...metadata };
    }),
    billOfMaterials: [...rows.values()],
  };
}
