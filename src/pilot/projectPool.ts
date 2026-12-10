import { parseCatalog, parseModel, type CatalogEntry, type PilotModel } from './model';
import { immutableSnapshot, parseLibrary, type Project, type ProjectCheckpoint, type ProjectLibrary, type Version } from './project';

type Reference = { modelRef?: string; catalogRef: string };
type VersionReference = Omit<Version, 'model' | 'catalog'> & Reference;
type CheckpointReference = Omit<ProjectCheckpoint, 'contents'> & {
  contents: Omit<ProjectCheckpoint['contents'], 'model' | 'catalog'> & Required<Reference>;
};
type ProjectReference = Omit<Project, 'model' | 'versions' | 'checkpoints'> & {
  modelRef: string; versions: VersionReference[]; checkpoints?: CheckpointReference[];
};
type LibraryReferences = { activeId?: string; projects: ProjectReference[] };

function contentKey(value: object): string {
  return JSON.stringify(value, (_key: string, item: unknown) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return item;
    const record = item as Record<string, unknown>;
    return Object.fromEntries(Object.keys(record).sort().map(key => [key, record[key]]));
  });
}

class SnapshotPool<T extends object> {
  readonly values = new Map<string, T>();
  private readonly identities = new WeakMap<T, string>();
  private contents?: Map<string, string>;

  add(id: string, value: T) {
    this.values.set(id, value);
    this.identities.set(value, id);
    this.contents?.set(contentKey(value), id);
  }

  get(ref: unknown): T {
    const result = typeof ref === 'string' ? this.values.get(ref) : undefined;
    if (!result) throw new Error('项目存档缺少模型或料号目录引用。');
    return result;
  }

  private find(key: string) {
    this.contents ??= new Map([...this.values].map(([id, value]) => [contentKey(value), id]));
    return this.contents.get(key);
  }

  link(value: T, previous?: SnapshotPool<T>): string {
    const localId = this.identities.get(value);
    if (localId) return localId;
    let previousId = previous?.identities.get(value);
    if (!previousId) {
      const key = contentKey(value);
      previousId = previous?.find(key);
      const equal = this.find(key);
      if (equal) {
        this.identities.set(value, equal);
        return equal;
      }
    }
    const id = previousId ?? crypto.randomUUID();
    this.add(id, previousId ? previous!.get(previousId) : value);
    this.identities.set(value, id);
    return id;
  }
}

export class ProjectPool {
  readonly models = new SnapshotPool<PilotModel>();
  readonly catalogs = new SnapshotPool<CatalogEntry[]>();

  hydrate(references: unknown): ProjectLibrary {
    return parseLibrary(references, {
      modelKey: 'modelRef', catalogKey: 'catalogRef',
      model: id => this.models.get(id), catalog: id => this.catalogs.get(id),
    });
  }

  readModel(id: string, value: unknown) {
    this.models.add(id, immutableSnapshot(parseModel(value)));
  }

  readCatalog(id: string, value: unknown) {
    this.catalogs.add(id, immutableSnapshot(parseCatalog(value)));
  }
}

export function normalizeLibrary(library: ProjectLibrary, previous?: ProjectPool) {
  const pool = new ProjectPool();
  const modelRef = (model: PilotModel) => pool.models.link(model, previous?.models);
  const catalogRef = (catalog: CatalogEntry[]) => pool.catalogs.link(catalog, previous?.catalogs);
  const references: LibraryReferences = {
    activeId: library.activeId,
    projects: library.projects.map(({ model, versions, checkpoints, ...project }) => ({
      ...project,
      modelRef: modelRef(model),
      versions: versions.map(({ model, catalog, ...version }) => ({
        ...version, modelRef: model && modelRef(model), catalogRef: catalogRef(catalog),
      })),
      checkpoints: checkpoints?.map(({ contents: { model, catalog, ...draft }, ...checkpoint }) => ({
        ...checkpoint, contents: { ...draft, modelRef: modelRef(model), catalogRef: catalogRef(catalog) },
      })),
    })),
  };
  return { references, pool };
}

export function portableLibrary(library: ProjectLibrary) {
  const { references, pool } = normalizeLibrary(library);
  return {
    ...references, pool: { models: Object.fromEntries(pool.models.values), catalogs: Object.fromEntries(pool.catalogs.values) },
  };
}
