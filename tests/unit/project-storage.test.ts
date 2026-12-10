import 'fake-indexeddb/auto';
import { beforeEach, expect, test, vi } from 'vitest';
import { libraryKey, type ProjectLibrary } from '../../src/pilot/project';
import { archiveDbName, archiveRecordKey, archiveStoreName, commitArchive, loadLibrary, StaleLibraryError } from '../../src/pilot/projectStorage';

const values = new Map<string, string>();
beforeEach(async () => {
  vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null });
  values.clear();
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(archiveDbName);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
});

const revision = (library: ProjectLibrary) => ({ ...library, activeId: 'NEXT' });

test('a synchronized archive still rejects an edit queued against an older revision', async () => {
  const saved = await commitArchive(await loadLibrary(), null, revision);
  const update = vi.fn(revision);
  await expect(commitArchive(saved, null, update)).rejects.toThrow(StaleLibraryError);
  expect(update).not.toHaveBeenCalled();
});

test('an edit detects another writer before the sync event arrives', async () => {
  const old = await loadLibrary();
  const external = await commitArchive(old, old.revision, revision);
  const update = vi.fn(revision);
  await expect(commitArchive(old, old.revision, update)).rejects.toThrow(StaleLibraryError);
  expect(update).not.toHaveBeenCalled();
  expect((await loadLibrary()).revision).toBe(external.revision);
});

test('consecutive successful commits calculate changes from the latest snapshot', async () => {
  const first = await commitArchive(await loadLibrary(), null, revision);
  const noChange = vi.fn(library => library);
  expect(await commitArchive(first, first.revision, noChange)).toBe(first);
  expect(noChange).toHaveBeenCalledWith(first.library);
});

test.each([null, '{ "projects": [] }'])('failed downloads restore the prior revision (%s)', async raw => {
  if (raw !== null) values.set(libraryKey, raw);
  const saved = await loadLibrary();
  const startDownload = vi.fn(() => { throw new Error('download failed'); });
  await expect(commitArchive(saved, saved.revision, revision, { startDownload })).rejects.toThrow('download failed');
  expect(startDownload).toHaveBeenCalledOnce();
  expect((await loadLibrary()).revision).toBe(saved.revision);
  expect(values.get(libraryKey) ?? null).toBe(raw);
});

test('an unwritable archive never starts a download', async () => {
  const saved = await loadLibrary();
  const write = vi.spyOn(IDBObjectStore.prototype, 'put')
    .mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
  try {
    const startDownload = vi.fn();
    await expect(commitArchive(saved, saved.revision, revision, { startDownload })).rejects.toThrow(DOMException);
    expect(startDownload).not.toHaveBeenCalled();
    expect((await loadLibrary()).revision).toBe(saved.revision);
  } finally { write.mockRestore(); }
});

test('a failed download does not roll back a newer archive write', async () => {
  const saved = await loadLibrary();
  let competingWrite: Promise<void> | undefined;
  const startDownload = () => {
    competingWrite = new Promise<void>((resolve, reject) => {
      const open = indexedDB.open(archiveDbName);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const transaction = db.transaction(archiveStoreName, 'readwrite');
        const store = transaction.objectStore(archiveStoreName);
        const read = store.get(archiveRecordKey);
        read.onsuccess = () => { store.put({ ...read.result, revision: 'external-revision' }, archiveRecordKey); };
        transaction.oncomplete = () => { db.close(); resolve(); };
        transaction.onabort = () => { db.close(); reject(transaction.error); };
      };
    });
    throw new Error('download failed');
  };
  await expect(commitArchive(saved, saved.revision, revision, { startDownload })).rejects.toThrow('download failed');
  await competingWrite;
  expect((await loadLibrary()).revision).toBe('external-revision');
});
