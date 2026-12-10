import { libraryKey, readLibrary, type ProjectLibrary } from './project';
import { normalizeLibrary, ProjectPool } from './projectPool';

export const archiveDbName = 'brick-pilot-archive';
export const archiveStoreName = 'library';
export const archiveRecordKey = 'current';
export const archiveChannelName = 'brick-pilot-archive-updates';
const modelStore = 'models';
const catalogStore = 'catalogs';
const stores = [archiveStoreName, modelStore, catalogStore];

export type SavedArchive = { revision: string | null; raw: string | null; library: ProjectLibrary; error: string };
type StoredArchive = {
  revision: string;
  references: ReturnType<typeof normalizeLibrary>['references'];
  modelIds: string[];
  catalogIds: string[];
};
const pools = new WeakMap<SavedArchive, ProjectPool>();

const corruptedMessage = '浏览器存档无法读取。可以下载原始存档，或使用有效的项目备份恢复。';
const unavailableMessage = '无法访问浏览器存储。请检查此站点的存储权限。';

export class StaleLibraryError extends Error {
  constructor() {
    super('其他标签页刚更新了存档，请核对同步后的项目再重试。');
  }
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transact<T>(mode: IDBTransactionMode, action: (transaction: IDBTransaction) => Promise<T>) {
  const request = indexedDB.open(archiveDbName, 1);
  request.onupgradeneeded = () => {
    for (const name of stores) request.result.createObjectStore(name);
  };
  const database = await requestResult(request);
  try {
    const transaction = database.transaction(stores, mode);
    const completion = new Promise<{ error?: Error }>(resolve => {
      transaction.oncomplete = () => resolve({});
      transaction.onabort = () => resolve({ error: transaction.error ?? new DOMException('IndexedDB transaction aborted', 'AbortError') });
    });
    let result: T;
    try {
      result = await action(transaction);
    } catch (failure) {
      try { transaction.abort(); } catch { /* IndexedDB may already have aborted. */ }
      await completion;
      throw failure;
    }
    const { error } = await completion;
    if (error) throw error;
    return result;
  } finally {
    database.close();
  }
}

function readHeader(transaction: IDBTransaction): Promise<StoredArchive | undefined> {
  return requestResult(transaction.objectStore(archiveStoreName).get(archiveRecordKey));
}

function savedSnapshot(revision: string, library: ProjectLibrary, pool: ProjectPool): SavedArchive {
  const saved = { revision, library, raw: null, error: '' };
  pools.set(saved, pool);
  return saved;
}

function emptySnapshot(revision: string | null = null, error = '', raw: string | null = null): SavedArchive {
  return { revision, raw, library: { projects: [] }, error };
}

async function readStored(previous?: SavedArchive) {
  return transact('readonly', async transaction => {
    const archive = await readHeader(transaction);
    if (archive === undefined) return undefined;
    if (previous && archive.revision === previous.revision) return previous;
    try {
      if (typeof archive.revision !== 'string' || !Array.isArray(archive.modelIds) || !Array.isArray(archive.catalogIds)) {
        throw new Error(corruptedMessage);
      }
      const pool = new ProjectPool();
      const prior = previous && pools.get(previous);
      async function restore<T>(name: string, ids: string[], existing: Map<string, T> | undefined,
        reuse: (id: string, value: T) => void, read: (id: string, value: unknown) => void) {
        const store = transaction.objectStore(name);
        await Promise.all(ids.map(async id => {
          if (typeof id !== 'string') throw new Error(corruptedMessage);
          const value = existing?.get(id);
          if (value) reuse(id, value);
          else read(id, await requestResult(store.get(id)));
        }));
      }
      await Promise.all([
        restore(modelStore, archive.modelIds, prior?.models.values,
          (id, value) => pool.models.add(id, value), (id, value) => pool.readModel(id, value)),
        restore(catalogStore, archive.catalogIds, prior?.catalogs.values,
          (id, value) => pool.catalogs.add(id, value), (id, value) => pool.readCatalog(id, value)),
      ]);
      return savedSnapshot(archive.revision, pool.hydrate(archive.references), pool);
    } catch (failure) {
      if (failure instanceof DOMException) throw failure;
      return emptySnapshot(archive.revision ?? null, '浏览器存档无法读取。可以使用有效的项目备份恢复。');
    }
  });
}

function writeArchive(transaction: IDBTransaction, before: StoredArchive | undefined, next: StoredArchive | undefined,
  pool: ProjectPool) {
  function syncPool(name: string, oldIds: string[] | undefined, values: Map<string, unknown>) {
    const existing = new Set(Array.isArray(oldIds) ? oldIds : []);
    const store = transaction.objectStore(name);
    for (const [id, value] of values) if (!existing.has(id)) store.put(value, id);
    for (const id of existing) if (!values.has(id)) store.delete(id);
  }
  syncPool(modelStore, before?.modelIds, pool.models.values);
  syncPool(catalogStore, before?.catalogIds, pool.catalogs.values);
  const store = transaction.objectStore(archiveStoreName);
  if (next) store.put(next, archiveRecordKey);
  else store.delete(archiveRecordKey);
}

function prepareArchive(library: ProjectLibrary, existing?: ProjectPool) {
  const { references, pool } = normalizeLibrary(library, existing);
  const record: StoredArchive = {
    revision: crypto.randomUUID(), references,
    modelIds: [...pool.models.values.keys()], catalogIds: [...pool.catalogs.values.keys()],
  };
  return { record, pool };
}

export async function loadLibrary(previous?: SavedArchive): Promise<SavedArchive> {
  try {
    const existing = await readStored(previous);
    if (existing) return existing;
    const raw = localStorage.getItem(libraryKey);
    if (raw === null) return previous?.revision === null && !previous.error ? previous : emptySnapshot();
    let library: ProjectLibrary;
    try {
      library = readLibrary(raw);
    } catch {
      return emptySnapshot(null, corruptedMessage, raw);
    }
    const { record, pool } = prepareArchive(library);
    const migrated = await transact('readwrite', async transaction => {
      if (await readHeader(transaction)) return false;
      writeArchive(transaction, undefined, record, pool);
      return true;
    });
    // Keep the original bytes for users who may still need the legacy archive.
    return migrated ? savedSnapshot(record.revision, pool.hydrate(record.references), pool)
      : await readStored(previous) ?? emptySnapshot();
  } catch {
    return emptySnapshot(null, unavailableMessage);
  }
}

export async function commitArchive(latest: SavedArchive, expectedRevision: string | null,
  update: (library: ProjectLibrary) => ProjectLibrary, { recovering = false, startDownload }: {
    recovering?: boolean; startDownload?: () => void;
  } = {}): Promise<SavedArchive> {
  if (latest.revision !== expectedRevision) throw new StaleLibraryError();
  const previousPool = pools.get(latest);
  const committed = await transact('readwrite', async transaction => {
    const before = await readHeader(transaction);
    if ((before?.revision ?? null) !== expectedRevision) throw new StaleLibraryError();
    if (latest.error && !recovering) throw new Error(latest.error);
    const library = update(latest.library);
    const unchanged = library === latest.library || (before && library.activeId === latest.library.activeId
      && library.projects.length === latest.library.projects.length
      && library.projects.every((project, index) => project === latest.library.projects[index]));
    if (unchanged && !recovering) return undefined;
    const { record, pool } = prepareArchive(library, previousPool);
    writeArchive(transaction, before, record, pool);
    return { before, record, pool, library };
  });

  try {
    startDownload?.();
  } catch (failure) {
    if (committed) await transact('readwrite', async transaction => {
      if ((await readHeader(transaction))?.revision !== committed.record.revision) return;
      writeArchive(transaction, committed.record, committed.before, previousPool ?? new ProjectPool());
    });
    throw failure;
  }

  if (!committed) return latest;
  return savedSnapshot(committed.record.revision, committed.library, committed.pool);
}
