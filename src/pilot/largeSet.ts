import { generateSteps, inspect, supportLinks, type CatalogEntry, type PilotModel, type PilotPart, type Steps } from './model';

export const unassignedBag = 'unassigned';
// Bag IDs are user data; prefix the ID so it cannot collide with the special filters.
export const bagFilter = (id: string) => 'bag:' + id;
export const instanceFilter = (id: string) => 'instance:' + id;
export const definitionFilter = (id: string) => 'definition:' + id;

export function scopedParts(model: PilotModel, bag: string, component: string) {
  if (!bag && !component) return model.parts;
  const parents = new Map(model.submodelInstances?.map(({ id, parentId }) => [id, parentId]));
  const membership = new Map<string, boolean>();
  function inside(id?: string) {
    const ancestors: string[] = [];
    let result = false;
    for (let instance = id; instance; instance = parents.get(instance)) {
      if (instanceFilter(instance) === component || membership.get(instance)) {
        result = true;
        break;
      }
      if (membership.has(instance)) break;
      ancestors.push(instance);
    }
    for (const ancestor of ancestors) membership.set(ancestor, result);
    return result;
  }
  return model.parts.filter(part => (!bag || (part.bagId === undefined ? unassignedBag : bagFilter(part.bagId)) === bag)
    && (!component || (part.submodelId !== undefined && definitionFilter(part.submodelId) === component) || inside(part.submodelInstanceId)));
}

export function assignBag(model: PilotModel, ids: string[], bagId?: string): PilotModel {
  if (bagId !== undefined && !model.bags?.some(bag => bag.id === bagId)) throw new Error('目标分包不存在。');
  const selected = new Set(ids);
  const clearInstances = new Set(model.parts.flatMap(part =>
    bagId === undefined && selected.has(part.id) && part.submodelInstanceId ? [part.submodelInstanceId] : []));
  const parts = model.parts.map(part => selected.has(part.id) ? { ...part, bagId } : part);
  return { ...model, parts, submodelInstances: model.submodelInstances?.map(instance =>
    clearInstances.has(instance.id) ? { ...instance, bagId: undefined } : instance) };
}

const boundary = (part: PilotPart) => JSON.stringify([part.bagId, part.submodelInstanceId, part.submodelId, part.sourceStep]);
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

export function clusteredSteps(model: PilotModel): Steps {
  const byId = new Map(model.parts.map(part => [part.id, part]));
  const supports = supportLinks(model);
  const roots = new Map<string, string>();
  function root(id: string) {
    const path: string[] = [];
    while (roots.has(id)) {
      path.push(id);
      id = roots.get(id)!;
    }
    for (const child of path) roots.set(child, id);
    return id;
  }
  for (const [id, links] of supports) {
    for (const link of links) {
      const a = root(id), b = root(link);
      if (a !== b) roots.set(a, b);
    }
  }

  const runs: PilotPart[][] = [];
  let previous: string | undefined;
  for (const id of generateSteps(model).flat()) {
    const part = byId.get(id)!;
    const key = boundary(part);
    if (key !== previous) runs.push([]);
    runs.at(-1)!.push(part);
    previous = key;
  }

  const output: Steps = [];
  for (const run of runs) {
    const groups = new Map<string, PilotPart[]>();
    run.sort((a, b) => a.y - b.y || a.z - b.z || a.x - b.x || compare(a.id, b.id));
    for (const part of run) {
      const key = JSON.stringify([part.y, root(part.id), part.insertion === 'manual' || part.type === 'placeholder' ? part.id : null]);
      const group = groups.get(key) ?? [];
      group.push(part);
      groups.set(key, group);
    }
    for (const group of groups.values()) {
      for (let start = 0; start < group.length;) {
        const first = group[start++];
        const ids = [first.id];
        while (start < group.length && ids.length < 4) {
          const distance = (part: PilotPart) => Math.hypot(part.x - first.x, part.z - first.z);
          let best = start;
          const score = (part: PilotPart) => distance(part) + (part.type === first.type && part.color === first.color ? 0 : 1);
          for (let next = start + 1; next < Math.min(start + 12, group.length); next++) {
            if (score(group[next]) < score(group[best])) best = next;
          }
          ids.push(group[best].id);
          [group[start], group[best]] = [group[best], group[start]];
          start++;
        }
        output.push(ids);
      }
    }
  }
  return output;
}

function newOrderIssues(model: PilotModel, steps: Steps, catalog: CatalogEntry[], previous: ReturnType<typeof inspect>) {
  const existing = new Set(previous.map(issue => issue.id));
  return inspect(model, steps, catalog).filter(issue => !existing.has(issue.id));
}

export function moveBatch(model: PilotModel, steps: Steps, ids: string[], target: number, catalog: CatalogEntry[]): Steps {
  const selected = new Set(ids);
  const byId = new Map(model.parts.map(part => [part.id, part]));
  const destination = steps[target];
  const moving = steps.flat().filter(id => selected.has(id) && !destination?.includes(id));
  if (!destination?.length || !moving.length) return steps;
  const first = byId.get(destination[0]);
  if (!first || [...destination, ...moving].some(id => !byId.has(id) || boundary(byId.get(id)!) !== boundary(first))) {
    throw new Error('目标步骤与所选实例必须属于同一分包、子组件及 LDraw 原始步骤。');
  }
  const next = steps.map((step, index) => index === target ? [...step, ...moving] : step.filter(id => !selected.has(id)))
    .filter(step => step.length);
  const added = newOrderIssues(model, next, catalog, inspect(model, steps, catalog));
  if (added.some(issue => issue.severity === 'block')) throw new Error('调整会产生新的装配先后或路径阻断，请选择其他步骤。');
  return next;
}
