import type { Page } from '@playwright/test';
import { archiveDbName, archiveRecordKey, archiveStoreName } from '../../src/pilot/projectStorage';

export const archiveLocation = { name: archiveDbName, store: archiveStoreName, key: archiveRecordKey };

export async function archiveRevision(page: Page): Promise<string | undefined> {
  return page.evaluate(({ name, store, key }) => new Promise<string | undefined>((resolve, reject) => {
    const open = indexedDB.open(name);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const transaction = db.transaction(store);
      const request = transaction.objectStore(store).get(key);
      transaction.oncomplete = () => { db.close(); resolve(request.result?.revision); };
      transaction.onabort = () => { db.close(); reject(transaction.error); };
    };
  }), archiveLocation);
}
