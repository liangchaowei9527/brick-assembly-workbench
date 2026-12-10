import { partBounds } from '../assembly';
import type { IllustrationStepSummary } from './instructionData';
import type { PilotModel, PilotPart } from './model';
import { sharesFootprint } from './spatialIndex';

type Bounds = ReturnType<typeof partBounds>;
type Component = { id: string; definition: string; first: number; parts: PilotPart[]; steps: IllustrationStepSummary[]; bounds?: Bounds };

function extend(previous: Bounds | undefined, next: Bounds): Bounds {
  if (!previous) return next;
  const x = Math.min(previous.x, next.x), y = Math.min(previous.y, next.y), z = Math.min(previous.z, next.z);
  return {
    x, y, z,
    width: Math.max(previous.x + previous.width, next.x + next.width) - x,
    height: Math.max(previous.y + previous.height, next.y + next.height) - y,
    depth: Math.max(previous.z + previous.depth, next.z + next.depth) - z,
  };
}

export function markRepeatedComponents(model: PilotModel, steps: IllustrationStepSummary[]) {
  const instances = model.submodelInstances ?? [];
  const components = new Map<string, Component>(instances.filter(item => !item.parentId).map(item => [item.id, {
    id: item.id, definition: item.submodelId, first: Infinity, parts: [], steps: [],
  }]));
  const parents = new Map(instances.map(item => [item.id, item.parentId]));
  const membership = new Map<string, string>();
  const internalIds = new Map<string, Map<string, number>>();
  for (const instance of instances) {
    const path = [instance.id];
    let root = instance.id;
    while (parents.get(root) && !membership.has(root)) {
      root = parents.get(root)!;
      path.push(root);
    }
    root = membership.get(root) ?? root;
    for (const id of path) membership.set(id, root);
    const ids = internalIds.get(root) ?? new Map();
    ids.set(instance.id, ids.size);
    internalIds.set(root, ids);
  }
  const hasDuplicates = new Set([...components.values()].map(item => item.definition)).size < components.size;
  if (!hasDuplicates) return;

  const main: Bounds[] = [];
  for (const part of model.parts) {
    const id = membership.get(part.submodelInstanceId ?? '');
    const group = id && components.get(id);
    const bounds = partBounds(part);
    if (!group) main.push(bounds);
    else {
      group.parts.push(part);
      group.bounds = extend(group.bounds, bounds);
    }
  }
  const rejected = new Set<string>();
  for (const step of steps) {
    const ids = new Set(step.added.map(part => membership.get(part.submodelInstanceId ?? '')));
    for (const id of ids) {
      if (!id) continue;
      if (ids.size !== 1) rejected.add(id);
      else {
        const group = components.get(id)!;
        group.first = Math.min(group.first, step.index);
        group.steps.push(step);
      }
    }
  }

  const matching = new Map<string, Component[]>();
  const viable = [...components.values()].filter(group => group.bounds);
  const definitions = new Map(model.submodels?.map(item => [item.id, item.name]));
  for (const group of viable) {
    if (rejected.has(group.id) || group.parts.some(part => part.insertion === 'manual')
      || group.steps.reduce((count, step) => count + step.added.length, 0) !== group.parts.length
      || new Set(group.parts.map(part => part.bagId)).size > 1) continue;
    const bounds = group.bounds!;
    if (main.some(other => sharesFootprint(bounds, other))
      || viable.some(other => other !== group && sharesFootprint(bounds, other.bounds!))) continue;
    const ids = internalIds.get(group.id)!;
    const relative = (value: number, origin: number) => +(value - origin).toFixed(6);
    const key = JSON.stringify([group.definition, group.parts[0].bagId, group.steps.map(step => [
      step.settings.view, step.settings.solo, step.settings.local, step.settings.tip, step.notes, step.showLocal,
      step.added.map(part => [
        part.submodelId, ids.get(part.submodelInstanceId!), ids.get(parents.get(part.submodelInstanceId!) ?? ''),
        part.sourcePart, part.sourceColor, part.type, part.color, part.size, part.height, part.matrix, part.rotation,
        relative(part.x, bounds.x), relative(part.y, bounds.y), relative(part.z, bounds.z),
      ]),
    ])]);
    const matches = matching.get(key) ?? [];
    matches.push(group);
    matching.set(key, matches);
  }
  for (const groups of matching.values()) {
    if (groups.length < 2) continue;
    const first = groups.reduce((a, b) => a.first < b.first ? a : b);
    steps[first.first].groups?.push(`同袋重复子组件 ${definitions.get(first.definition) ?? first.definition} ×${groups.length}，各实例按图示位置安装。`);
  }
}
