import 'fake-indexeddb/auto';
import { beforeEach, expect, test } from 'vitest';
import { defaultStepSettings, saveStepSettings } from '../../src/pilot/instructionSettings';
import { parseModel } from '../../src/pilot/model';
import { createProject, currentVersion, libraryKey, markExported, restoreCheckpoint, revise, saveCheckpoint, versionModel } from '../../src/pilot/project';
import { encodeBackup, parseBackup } from '../../src/pilot/projectBackup';
import { archiveDbName, commitArchive, loadLibrary, StaleLibraryError } from '../../src/pilot/projectStorage';
import legacyModel from '../../src/pilot/fixtures/mini-display.json';

const entries = [{ sourcePart: 'ABC', sourceColor: '1', companyPart: 'M-1', companyColor: 'Blue' }];
const now = '2026-12-09T12:00:00.000Z';
const legacy = new Map<string, string>();
const local = { getItem: (key: string) => legacy.get(key) ?? null };

beforeEach(async () => {
  Object.defineProperty(globalThis, 'localStorage', { value: local, configurable: true });
  legacy.clear();
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(archiveDbName);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
});

test('migrates the original localStorage archive once, preserving models, history and backup parity', async () => {
  const project = createProject(parseModel(legacyModel), entries, 'import');
  const old = {
    activeId: project.id,
    projects: [{ ...saveCheckpoint(project, '原始记录', now), model: legacyModel }],
  };
  const raw = JSON.stringify(old);
  legacy.set(libraryKey, raw);
  const [loaded, secondTab] = await Promise.all([loadLibrary(), loadLibrary()]);
  const migrated = loaded.library.projects[0];
  expect(loaded.error).toBe('');
  expect(loaded.revision).toBeTruthy();
  expect(secondTab.revision).toBe(loaded.revision);
  expect(legacy.get(libraryKey)).toBe(raw);
  expect(migrated.model).toEqual(project.model);
  expect(migrated.checkpoints?.[0].contents.model).toBe(migrated.model);
  const fromOld = parseBackup({ format: 'brick-pilot-backup', schemaVersion: 1, library: old });
  const fromNew = parseBackup(JSON.parse(encodeBackup(loaded.library)));
  expect(fromNew).toEqual(fromOld);
  expect((await loadLibrary(loaded))).toBe(loaded);
});

test('preserves corrupt migration bytes and accepts recovery from a valid backup', async () => {
  legacy.set(libraryKey, '{bad data');
  const damaged = await loadLibrary();
  expect(damaged.raw).toBe('{bad data');
  expect(damaged.error).toBeTruthy();
  await expect(commitArchive(damaged, damaged.revision, () => ({ projects: [] }))).rejects.toThrow(/恢复/);
  const current = await commitArchive(damaged, damaged.revision, () => ({ projects: [] }), { recovering: true });
  expect(current.error).toBe('');
  expect((await loadLibrary()).revision).toBe(current.revision);
});

test('competing edits commit once and reject the stale updater atomically', async () => {
  const before = await loadLibrary();
  const project = createProject(parseModel(legacyModel), entries, 'import');
  const results = await Promise.allSettled([
    commitArchive(before, before.revision, () => ({ projects: [project] })),
    commitArchive(before, before.revision, () => ({ projects: [] })),
  ]);
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
  expect(results.find(result => result.status === 'rejected')).toMatchObject({ reason: expect.any(StaleLibraryError) });
  expect((await loadLibrary()).revision).toBeTruthy();
});

test('50 revisions and checkpoints persist one model and catalog snapshot for a 1,500-piece model', async () => {
  const registrySource = parseModel(legacyModel).parts.find(part => part.type === '1x1')!;
  const parts = Array.from({ length: 1_500 }, (_, index) => ({
    ...registrySource, id: `part-${index}`, x: index % 50, y: 0, z: Math.floor(index / 50),
  }));
  const model = parseModel({ schemaVersion: 2, name: 'M2 存储基准', parts });
  const base = createProject(model, entries, 'import');
  let saved = await loadLibrary();
  saved = await commitArchive(saved, saved.revision, () => ({ projects: [base], activeId: base.id }));
  const start = performance.now();
  for (let i = 0; i < 50; i++) {
    saved = await commitArchive(saved, saved.revision, library => {
      const project = markExported(library.projects[0], 'csv', now);
      const version = currentVersion(project);
      const edited = revise(project, { instruction: saveStepSettings(version.instruction!, version.steps[0], {
        ...defaultStepSettings, tip: `修订 ${i}`,
      }) });
      return { ...library, projects: [saveCheckpoint(edited, `节点 ${i}`, now)] };
    });
  }
  const elapsed = performance.now() - start;
  const reloaded = (await loadLibrary()).library.projects[0];
  expect(reloaded.versions).toHaveLength(51);
  expect(reloaded.checkpoints).toHaveLength(50);
  expect(reloaded.checkpoints?.[30].contents.model).toBe(reloaded.model);
  expect(versionModel(restoreCheckpoint(reloaded, reloaded.checkpoints![0]))).toBe(reloaded.model);
  const backup = JSON.parse(encodeBackup({ projects: [reloaded] }));
  expect(backup.schemaVersion).toBe(2);
  expect(Object.keys(backup.library.pool.models)).toHaveLength(1);
  expect(Object.keys(backup.library.pool.catalogs)).toHaveLength(1);
  expect(backup.library.projects[0].versions[1]).not.toHaveProperty('catalog');
  expect(elapsed / 50).toBeLessThan(100);
  console.info(`IndexedDB mock 1,500 pieces, 50 revisions + checkpoints: ${elapsed.toFixed(1)} ms total, ${(elapsed / 50).toFixed(1)} ms/revision`);
});
