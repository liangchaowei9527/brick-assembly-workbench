import { dimensions } from '../assembly';
import { record, type PilotModel, type PilotPart, type Steps } from './model';

export const views = { front: '斜前方', side: '斜右侧', back: '斜后方', 'opposite-side': '斜左侧' } as const;
export const localOptions = { auto: '自动', show: '始终显示', hide: '隐藏' } as const;
export const tipLimit = 600;

export type StepSettings = { view: keyof typeof views; local: keyof typeof localOptions; solo: boolean; tip: string };
type StoredSettings = StepSettings & { ids: string[] };
export type PendingSettings = Pick<StoredSettings, 'ids' | 'local' | 'tip'>;
export type InstructionSettings = { template: 'illustrated-v3'; steps: StoredSettings[]; pending: PendingSettings[] };

export const defaultStepSettings: StepSettings = { view: 'front', local: 'auto', solo: false, tip: '' };
export const newInstructionSettings = (): InstructionSettings => ({ template: 'illustrated-v3', steps: [], pending: [] });
export const stepKey = (ids: string[]) => JSON.stringify([...ids].sort());
export const stepSettings = (settings: InstructionSettings | undefined, ids: string[]): StepSettings => {
  const entry = settings?.steps.find(item => stepKey(item.ids) === stepKey(ids));
  return entry ? { view: entry.view, local: entry.local, solo: entry.solo, tip: entry.tip } : defaultStepSettings;
};

export function saveStepSettings(settings: InstructionSettings, ids: string[], value: StepSettings): InstructionSettings {
  const entry = { ids: [...ids].sort(), ...value, tip: value.tip.trim() };
  const key = stepKey(ids);
  const existing = settings.steps.findIndex(item => stepKey(item.ids) === key);
  const steps = [...settings.steps];
  if (entry.tip || entry.solo || entry.view !== 'front' || entry.local !== 'auto') {
    if (existing < 0) steps.push(entry);
    else steps[existing] = entry;
  } else if (existing >= 0) steps.splice(existing, 1);
  return { ...settings, steps };
}

function neighborhood(model: PilotModel, steps: Steps, index: number) {
  const byId = new Map(model.parts.map(part => [part.id, part]));
  const own = steps[index].map(id => byId.get(id));
  const geometry = (part?: PilotPart) => part && [part.id, part.x, part.y, part.z, part.type, part.color,
    part.rotation, part.matrix, part.height, part.size, part.mesh, part.sourcePart, part.sourceColor, part.insertion];
  const prior = steps.slice(0, index).flat().sort().flatMap(id => {
    const part = byId.get(id);
    if (!part) return [];
    const [w, d] = dimensions(part);
    return own.some(item => {
      if (!item) return false;
      const [iw, id] = dimensions(item);
      return part.x <= item.x + iw && item.x <= part.x + w && part.z <= item.z + id && item.z <= part.z + d;
    }) ? [geometry(part)] : [];
  });
  return JSON.stringify([own.map(geometry), prior]);
}

export function reconcileSettings(settings: InstructionSettings, before: PilotModel, previous: Steps,
  after: PilotModel, next: Steps): InstructionSettings {
  const indices = (steps: Steps) => new Map(steps.map((ids, index) => [stepKey(ids), index]));
  const oldIndices = indices(previous);
  const newIndices = indices(next);
  const pending = [...settings.pending];
  const steps = settings.steps.flatMap(entry => {
    const key = stepKey(entry.ids);
    const from = oldIndices.get(key);
    const to = newIndices.get(key);
    const changed = from === undefined || to === undefined
      || neighborhood(before, previous, from) !== neighborhood(after, next, to);
    if (changed && (entry.tip || entry.local !== 'auto')) {
      const { ids, tip, local } = entry;
      if (!pending.some(item => stepKey(item.ids) === key && item.tip === tip && item.local === local)) pending.push({ ids, tip, local });
    }
    if (to === undefined) return [];
    if (!changed) return [entry];
    return entry.solo || entry.view !== 'front' ? [{ ...entry, tip: '', local: 'auto' as const }] : [];
  });
  return { ...settings, steps, pending };
}

export function parseInstructionSettings(value: unknown): InstructionSettings | undefined {
  if (value === undefined) return undefined; // Version 2 archives predate the template field.
  function annotation(item: unknown): item is PendingSettings {
    return record(item) && Array.isArray(item.ids) && item.ids.length > 0 && item.ids.every(id => typeof id === 'string')
      && typeof item.tip === 'string' && item.tip.length <= tipLimit
      && typeof item.local === 'string' && Object.hasOwn(localOptions, item.local);
  }
  if (!record(value) || value.template !== 'illustrated-v3' || !Array.isArray(value.steps)
    || !value.steps.every(item => annotation(item) && 'solo' in item && typeof item.solo === 'boolean'
      && 'view' in item && typeof item.view === 'string' && Object.hasOwn(views, item.view))
    || !Array.isArray(value.pending) || !value.pending.every(annotation)) {
    throw new Error('存档中的说明书版面设置无效。');
  }
  return value as InstructionSettings;
}
