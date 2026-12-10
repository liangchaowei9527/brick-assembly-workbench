import { dimensions, hasStudAt, hasVerticalGrid, modelFloor, palette, partBounds, partNames, partSpec, topStudFootprint } from '../assembly';
import { markRepeatedComponents } from './instructionGroups';
import { inspect, matchCatalog, sourceKey, type BillLine, type PilotPart } from './model';
import { stepSettings, type StepSettings } from './instructionSettings';
import { assemblyBounds, buildProjectionIndex, includeProjection, partTop, type Point, type ProjectionBounds } from './instructionProjection';
import { versionModel, type Project, type Version } from './project';

export type Cell = { x: number; z: number };
export type PickCard = {
  part: PilotPart; ids: string[]; label: string; quantity: number; partNumber: string; colorNumber: string;
  status: BillLine['status']; tag?: number;
};
export type Placement = {
  part: PilotPart; cells: Cell[]; contacts: Cell[]; extension?: Point; anchor?: Point; tag?: number;
  mode: 'ground' | 'vertical' | 'manual' | 'uncertain';
};
export type IllustrationStepSummary = {
  index: number; added: PilotPart[]; cards: PickCard[]; showLocal: boolean;
  complex: boolean; focus: boolean; settings: StepSettings; notes: string[];
  bagKey?: string; groups?: string[];
};
export type IllustrationStep = IllustrationStepSummary & {
  visible: PilotPart[]; prior: Map<string, PilotPart>; placements: Placement[];
};

export const cellKey = ({ x, z }: Cell) => `${x},${z}`;

export function footprint(part: PilotPart): Cell[] {
  const [w, d] = dimensions(part);
  if (!hasVerticalGrid(part) || part.type === 'placeholder') {
    return [{ x: part.x + (w - 1) / 2, z: part.z + (d - 1) / 2 }];
  }
  const cells = [];
  for (let z = 0; z < Math.ceil(d - 1e-8); z++) {
    for (let x = 0; x < Math.ceil(w - 1e-8); x++) cells.push({ x: part.x + x, z: part.z + z });
  }
  return cells;
}

function supports(other: PilotPart | undefined, part: PilotPart, { x, z }: Cell) {
  return other && hasStudAt(topStudFootprint(other), x, z) && Math.abs(partTop(other) - partBounds(part).y) < 1e-6;
}

function pickCards(parts: PilotPart[], mappings: ReturnType<typeof matchCatalog>): PickCard[] {
  const groups = new Map<string, PickCard>();
  for (const part of parts) {
    const entries = mappings.get(sourceKey(part)) ?? [];
    const status = entries.length === 1 ? 'matched' : entries.length ? 'ambiguous' : 'unmapped';
    const partNumber = status === 'matched' ? entries[0].companyPart : part.sourcePart;
    const colorNumber = status === 'matched' ? entries[0].companyColor : part.sourceColor;
    const key = JSON.stringify([part.type, part.color, status, partNumber, colorNumber]);
    const group = groups.get(key) ?? { part, ids: [], quantity: 0, label: '', partNumber, colorNumber, status };
    group.ids.push(part.id);
    group.quantity += 1;
    group.label = `${palette[part.color].name} ${part.mesh ? '特殊件' : partNames[part.type].replace(/ 砖$/, '')} ×${group.quantity}`;
    groups.set(key, group);
  }
  const cards = [...groups.values()];
  const appearance = (part: PilotPart) => `${part.mesh ?? part.type}:${part.color}`;
  const counts = new Map<string, number>();
  for (const { part } of cards) counts.set(appearance(part), (counts.get(appearance(part)) ?? 0) + 1);
  let tag = 1;
  for (const card of cards) if (counts.get(appearance(card.part))! > 1) card.tag = tag++;
  return cards;
}

function overhang(cells: Cell[], contacts: Cell[]): [number, number] | undefined {
  if (!contacts.length || contacts.length === cells.length) return undefined;
  const mean = (group: Cell[], axis: keyof Cell) => group.reduce((sum, cell) => sum + cell[axis], 0) / group.length;
  const direction: [number, number] = [Math.sign(mean(cells, 'x') - mean(contacts, 'x')), Math.sign(mean(cells, 'z') - mean(contacts, 'z'))];
  return direction.some(Boolean) ? direction : undefined;
}

// A shape can be easy to misplace when it fits other studs at the same height.
const heightKey = (y: number) => Math.round(y / 1e-6);

function similarTargets(placements: Placement[], prior: Map<string, PilotPart>, tiers: Map<number, Set<string>>) {
  const vertical = placements.filter(item => item.mode === 'vertical');
  if (!vertical.length) return false;
  const occupied = new Map(placements.flatMap(item => item.cells.map(cell => [`${item.part.y}:${cellKey(cell)}`, item] as const)));
  return vertical.some(({ part, cells }) => {
    const height = heightKey(partBounds(part).y);
    for (const tier of [height - 1, height, height + 1]) {
      for (const supportKey of tiers.get(tier) ?? []) {
        const [x, z] = supportKey.split(',').map(Number);
        if ((x === part.x && z === part.z) || !supports(prior.get(supportKey), part, { x, z })) continue;
        const target = cells.map(cell => ({ x: cell.x - part.x + x, z: cell.z - part.z + z }));
        if (!target.every(cell => supports(prior.get(cellKey(cell)), part, cell))) continue;
        const occupants = target.map(cell => occupied.get(`${part.y}:${cellKey(cell)}`));
        if (occupants.includes(undefined)) return true;
        const other = occupants[0]!;
        if (other.cells.length === target.length && occupants.every(item => item === other)
          && (other.part.type !== part.type || other.part.color !== part.color || sourceKey(other.part) !== sourceKey(part))) return true;
      }
    }
    return false;
  });
}

function cover(surface: Map<string, PilotPart>, part: PilotPart, cells: Cell[], tiers?: Map<number, Set<string>>) {
  const y = partTop(part);
  const roof = tiers && topStudFootprint(part);
  for (const cell of cells) {
    const key = cellKey(cell);
    const previous = surface.get(key);
    if (previous && partTop(previous) >= y) continue;
    surface.set(key, part);
    if (!tiers) continue;
    if (previous) tiers.get(heightKey(partTop(previous)))?.delete(key);
    if (!hasStudAt(roof, cell.x, cell.z)) continue;
    const height = heightKey(y);
    const keys = tiers.get(height) ?? new Set();
    keys.add(key);
    tiers.set(height, keys);
  }
}

function resolveSteps(modelParts: PilotPart[], version: Version) {
  const byId = new Map(modelParts.map(part => [part.id, part]));
  const parts: PilotPart[] = [];
  const seen = new Set<string>();
  const ranges = version.steps.map(ids => {
    const from = parts.length;
    const added = [...new Set(ids)].flatMap(id => {
      const part = byId.get(id);
      if (!part) return [];
      if (!seen.has(id)) {
        seen.add(id);
        parts.push(part);
      }
      return [part];
    });
    return { added, from, upto: parts.length, settings: stepSettings(version.instruction, ids), overlapping: new Set<string>() };
  });
  return { parts, ranges };
}

export function indexInstructions(project: Project, version: Version) {
  const model = versionModel(project, version);
  const bags = new Map(model.bags?.map(item => [item.id, item.name]));
  const definitions = new Map(model.submodels?.map(item => [item.id, item.name]));
  const instances = new Map(model.submodelInstances?.map(item => [item.id, item]));
  const mappings = matchCatalog(version.catalog);
  const uncertainIds = new Set(inspect(model, version.steps, version.catalog)
    .filter(issue => ['support', 'path', 'order', 'duplicate'].includes(issue.code)).map(issue => issue.partId));
  const hasBase = model.parts.some(part => partSpec(part).kind === 'baseplate');
  const floor = modelFloor(model.parts);
  const { parts, ranges } = resolveSteps(model.parts, version);
  const projections = new Map([...new Set(ranges.map(range => range.settings.view))]
    .map(view => [view, buildProjectionIndex(parts, view)]));

  function place(range: typeof ranges[number], prior: Map<string, PilotPart>): Placement[] {
    const visible = projections.get(range.settings.view)!.visible;
    return range.added.map(part => {
      const cells = footprint(part);
      const contacts = cells.filter(cell => supports(prior.get(cellKey(cell)), part, cell));
      const ground = Math.abs(partBounds(part).y - floor) < 1e-6
        && (partSpec(part).kind === 'baseplate' || !hasBase);
      const mode = part.insertion === 'manual' ? 'manual'
        : uncertainIds.has(part.id) || range.overlapping.has(part.id) ? 'uncertain'
          : ground ? 'ground'
            : contacts.length ? 'vertical' : 'uncertain';
      const [w, d] = dimensions(part);
      let anchor: Point | undefined = [part.x + w / 2, part.z + d / 2];
      if (!visible(part, ...anchor, range.upto)) {
        const cell = cells.find(({ x, z }) => visible(part, x + .5, z + .5, range.upto));
        anchor = cell ? [cell.x + .5, cell.z + .5] : undefined;
      }
      return { part, cells, mode, anchor, contacts: mode === 'vertical' ? contacts : [],
        extension: mode === 'vertical' ? overhang(cells, contacts) : undefined };
    });
  }

  const surface = new Map<string, PilotPart>();
  const tiers = new Map<number, Set<string>>();
  const layers = new Map<string, PilotPart>();
  const frames = new Map<StepSettings['view'], ProjectionBounds>();
  let lastView: StepSettings['view'] = 'front';
  const steps: IllustrationStepSummary[] = ranges.map((range, index) => {
    const { added, settings, overlapping } = range;
    for (const part of added) {
      const y = partBounds(part).y;
      for (const cell of footprint(part)) {
        const key = `${y}:${cellKey(cell)}`;
        const other = layers.get(key);
        if (other && other.id !== part.id) {
          overlapping.add(other.id);
          overlapping.add(part.id);
        }
        layers.set(key, part);
      }
    }
    const placements = place(range, surface);
    const cards = pickCards(added, mappings);
    const notes: string[] = [];
    if (index && lastView !== settings.view) notes.push('本步换面。对照上一步的 X / Z 方位标旋转模型。');
    lastView = settings.view;
    const manual = placements.some(item => item.mode === 'manual');
    const uncertain = placements.some(item => item.mode === 'uncertain');
    const partial = placements.filter(item => item.mode === 'vertical' && item.contacts.length < item.cells.length);
    if (manual) notes.push(settings.tip ? '「手」标出人工装入件的最终位置，请按操作提示装入。' : '「手」标出人工装入件的最终位置，装入方式待补充。');
    if (uncertain) notes.push('部分零件的落位或装入路径待核对，按工作台检查结果修正。');
    if (partial.length && partial.every(item => item.contacts.length === 1)) {
      notes.push(model.meshes ? '俯视图中的圆点标出已识别的对位凸点。'
        : partial.length > 1 ? '俯视图中，标出伸出方向的每块砖只压住一颗凸点。' : '俯视图中，伸出的砖只压住一颗凸点。');
    }
    const obscured = placements.some(item => !item.anchor);
    if (obscured) notes.push('主图虚线标出被遮挡的新增砖。');
    const target = assemblyBounds(added, settings.view);
    for (const view of projections.keys()) {
      const addedBounds = view === settings.view ? target : assemblyBounds(added, view);
      if (addedBounds) frames.set(view, includeProjection(frames.get(view), addedBounds));
    }
    const full = frames.get(settings.view);
    const focus = Boolean(settings.local !== 'hide' && target && full && Math.max(full.right - full.left, full.bottom - full.top) >= 23
      && Math.max(target.right - target.left, target.bottom - target.top) + 5
        < Math.max(full.right - full.left, full.bottom - full.top) * .55);
    if (focus && cards.length >= 2 && cards.length <= 8) cards.forEach((card, index) => { card.tag = index + 1; });
    const tags = cards.some(card => card.tag !== undefined);
    if (tags) notes.push('按取件卡编号对照装配图。');
    const localRecommended = Boolean(partial.length || manual || obscured || tags || focus || similarTargets(placements, surface, tiers));
    const showLocal = settings.local === 'show' || settings.local === 'auto' && localRecommended;
    const occupied = new Set(placements.flatMap(item => item.cells.map(cellKey)));
    const stacked = occupied.size < placements.reduce((sum, item) => sum + item.cells.length, 0);
    for (const { part, cells } of placements) cover(surface, part, cells, tiers);
    const bagIds = [...new Set(added.map(part => part.bagId ?? ''))].sort();
    const bagKey = bags.size ? JSON.stringify(bagIds) : undefined;
    const groups = bagKey ? [`分包\u3000${bagIds.map(id => bags.get(id) ?? '未分包').join('、')}`] : [];
    const components = new Map(added.flatMap(part => part.submodelId
      ? [[part.submodelInstanceId ?? part.submodelId, part] as const] : []));
    for (const [id, part] of components) {
      const instance = instances.get(id);
      const parent = instance?.parentId ? instances.get(instance.parentId) : undefined;
      const name = definitions.get(part.submodelId!) ?? part.submodelId;
      groups.push(`子步骤\u3000${name}${instance ? ' · ' + id : ''}${parent
        ? ` → ${definitions.get(parent.submodelId)} · ${parent.id}` : instance ? ' → 主模型' : ''}`);
    }
    return { index, added, cards, showLocal, focus, complex: localRecommended || uncertain || stacked || added.length > 4, settings, bagKey, groups,
      notes: showLocal ? notes : notes.filter(note => !note.startsWith('俯视图中')) };
  });
  markRepeatedComponents(model, steps);
  return {
    steps,
    materializeStep(index: number): IllustrationStep {
      const range = ranges[index];
      const prior = new Map<string, PilotPart>();
      for (let i = 0; i < range.from; i++) cover(prior, parts[i], footprint(parts[i]));
      const step = steps[index];
      const tags = new Map(step.cards.flatMap(card => card.tag ? card.ids.map(id => [id, card.tag] as const) : []));
      const placements = place(range, prior).map(item => ({ ...item, tag: tags.get(item.part.id) }));
      return { ...step, visible: parts.slice(0, range.upto), prior, placements };
    },
  };
}

export function illustrationSteps(project: Project, version: Version): IllustrationStep[] {
  const index = indexInstructions(project, version);
  return index.steps.map(step => index.materializeStep(step.index));
}
