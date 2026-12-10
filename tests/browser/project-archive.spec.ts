import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { parseModel } from '../../src/pilot/model';
import { createProject, libraryKey } from '../../src/pilot/project';
import { encodeBackup, parseBackup } from '../../src/pilot/projectBackup';
import { archiveChannelName } from '../../src/pilot/projectStorage';
import { archiveLocation, archiveRevision } from './archive-support';

async function downloadBackup(page: import('@playwright/test').Page) {
  const [backup] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: '下载项目备份' }).click(),
  ]);
  return { name: backup.suggestedFilename(), mimeType: 'application/json', buffer: await readFile((await backup.path())!) };
}

test('the model upload opens a project backup and preserves the previously open project', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '打开演示项目' }).click();
  const selector = page.getByLabel('本地项目');
  await expect(page.getByRole('heading', { name: '迷你展台' })).toBeVisible();
  await expect(selector).toBeEnabled();
  const previous = await selector.inputValue();
  const demo = JSON.parse(await readFile(new URL('../../src/pilot/fixtures/mini-display.json', import.meta.url), 'utf8'));
  const project = createProject(parseModel({ ...demo, name: '展墙验收备份' }), [], 'import');
  const modelUpload = page.getByLabel('导入模型 JSON / LDraw');
  await modelUpload.setInputFiles({ name: '展墙备份.json', mimeType: 'application/json',
    buffer: Buffer.from(encodeBackup({ activeId: project.id, projects: [project] })) });
  await expect(page.getByRole('heading', { name: '展墙验收备份' })).toBeVisible();
  await expect(selector).toHaveValue(project.id);
  await expect(selector.locator('option').nth(1)).toHaveAttribute('value', previous);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.reload();
  await expect(selector).toHaveValue(project.id);
});

test('the model upload points a catalog at the mapping import', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '打开演示项目' }).click();
  const upload = page.getByLabel('导入模型 JSON / LDraw');
  await expect(upload).toBeEnabled();
  const before = await archiveRevision(page);
  await upload.setInputFiles({ name: '礼物盒-料号目录.json', mimeType: 'application/json',
    buffer: await readFile(new URL('../../docs/pilot/full-present/catalog.json', import.meta.url)) });
  await expect(page.getByRole('alert')).toContainText('导入料号目录 JSON');
  expect(await archiveRevision(page)).toBe(before);
});

test('deletes only the selected local project after confirmation', async ({ page }) => {
  await page.goto('/');
  const remove = page.getByRole('button', { name: '删除项目', exact: true });
  await expect(remove).toBeDisabled({ timeout: 3000 });

  const model = await readFile(new URL('../../src/pilot/fixtures/mini-display.json', import.meta.url));
  const input = page.getByLabel('导入模型 JSON');
  const select = page.getByLabel('本地项目');
  const file = { name: 'mini-display.json', mimeType: 'application/json', buffer: model };
  await input.setInputFiles(file);
  await expect(select.locator('option')).toHaveCount(2);
  const retained = await select.inputValue();
  await input.setInputFiles(file);
  await expect(select.locator('option')).toHaveCount(3);
  const selected = await select.inputValue();
  expect(selected).not.toBe(retained);

  page.once('dialog', dialog => dialog.dismiss());
  await remove.click();
  await expect(select).toHaveValue(selected);
  await expect(select.locator('option')).toHaveCount(3);

  const [confirmation] = await Promise.all([
    page.waitForEvent('dialog').then(async dialog => {
      const message = dialog.message();
      await dialog.accept();
      return message;
    }),
    remove.click(),
  ]);
  expect(confirmation).toContain(selected.slice(0, 6));
  await expect(page.getByRole('status')).toContainText('已删除本地项目');
  await expect(select).toHaveValue('');
  await expect(remove).toBeDisabled();

  await page.reload();
  await expect(select.locator('option')).toHaveCount(2);
  await expect(select.locator('option').nth(1)).toHaveAttribute('value', retained);
  await select.selectOption(retained);
  await expect(remove).toBeEnabled();
});

test('moves a project with versions, reviews and checkpoints into another browser context', async ({ page, browser }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '打开演示项目' }).click();
  await page.getByLabel('历史节点名称').fill('复搭前');
  await page.getByRole('button', { name: '保存历史节点' }).click();
  await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '导出 试拼稿 PDF' }).click()]);
  await page.getByLabel('复搭人员').fill('测试员');
  await page.getByLabel('结论').selectOption('pass');
  await page.getByRole('button', { name: '保存复搭记录' }).click();
  await page.getByRole('button', { name: '正式发布' }).click();
  await page.getByRole('button', { name: '第 2 步 3 件' }).click();
  await page.getByRole('button', { name: '拆成两步' }).click();
  await expect(page.getByText(/V002 · 未导出草稿/)).toBeVisible();
  const file = await downloadBackup(page);
  const expected = parseBackup(JSON.parse(file.buffer.toString()));
  expect(await archiveRevision(page)).toBeTruthy();
  expect(await page.evaluate(key => localStorage.getItem(key), libraryKey)).toBeNull();
  const target = await browser.newContext({ baseURL: page.url() });
  try {
    const restored = await target.newPage();
    await restored.goto('/');
    const upload = restored.getByLabel('导入项目备份');
    await upload.setInputFiles(file);
    await expect(restored.getByText(/V002 · 未导出草稿/)).toBeVisible();
    await expect(restored.getByText('复搭前', { exact: true })).toBeVisible();
    await restored.getByLabel('查看版本').selectOption('1');
    await expect(restored.getByText(/V001 · 已发布/)).toBeVisible();
    await expect(restored.getByText(/通过 · 测试员/)).toBeVisible();
    await upload.setInputFiles(file);
    await expect(restored.getByRole('status').filter({ hasText: '备份中的项目已存在' })).toBeVisible();
    const savedRevision = await archiveRevision(restored);
    const saved = parseBackup(JSON.parse((await downloadBackup(restored)).buffer.toString()));
    expect(saved).toEqual(expected);

    const changed = { format: 'brick-pilot-backup', schemaVersion: 1, library: structuredClone(expected) };
    changed.library.projects[0].model.name = '不同内容';
    await upload.setInputFiles({ ...file, buffer: Buffer.from(JSON.stringify(changed)) });
    await expect(restored.getByRole('alert')).toContainText('项目编号冲突');
    expect(await archiveRevision(restored)).toBe(savedRevision);
  } finally {
    await target.close();
  }
});

test('offers the original bytes and can recover a valid backup when the archive cannot be read', async ({ page }) => {
  const damaged = '{"projects":[';
  await page.addInitScript(({ key, damaged }) => localStorage.setItem(key, damaged), { key: libraryKey, damaged });
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('浏览器存档无法读取');
  const [backup] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: '下载原始存档' }).click(),
  ]);
  expect(await readFile((await backup.path())!, 'utf8')).toBe(damaged);
  expect(await page.evaluate(key => localStorage.getItem(key), libraryKey)).toBe(damaged);

  const fixture = (name: string) => readFile(new URL(`../../src/pilot/fixtures/${name}.json`, import.meta.url), 'utf8').then(JSON.parse);
  const demo = await fixture('mini-display');
  const catalogue = await fixture('demo-catalog');
  const project = {
    id: 'TEST-RECOVERY', model: demo, kind: 'demo',
    versions: [{ number: 1, steps: demo.parts.map((part: { id: string }) => [part.id]), catalog: catalogue, reviews: [] }],
  };
  const file = {
    name: 'backup.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'brick-pilot-backup', schemaVersion: 1, library: { projects: [project] } })),
  };
  page.once('dialog', dialog => dialog.dismiss());
  await page.getByLabel('导入项目备份').setInputFiles(file);
  await expect(page.getByLabel('导入项目备份')).toBeEnabled();
  expect(await page.evaluate(key => localStorage.getItem(key), libraryKey)).toBe(damaged);
  page.once('dialog', dialog => dialog.accept());
  await page.getByLabel('导入项目备份').setInputFiles(file);
  await expect(page.getByRole('heading', { name: demo.name })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: '已从项目备份恢复存档' })).toBeVisible();
});

test('a cross-tab write waits for the library lock and rejects stale data', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '打开演示项目' }).click();
  await expect(page.getByText('项目已保存到此浏览器。', { exact: true })).toBeVisible();
  const select = page.getByLabel('本地项目');
  const originalId = await select.inputValue();
  const originalRevision = await archiveRevision(page);
  const other = await page.context().newPage();
  await other.goto('/');
  await other.evaluate(async key => {
    await new Promise<void>(ready => {
      void navigator.locks.request(key, () => new Promise<void>(resolve => {
        document.addEventListener('release-test-lock', () => resolve(), { once: true });
        ready();
      }));
    });
  }, libraryKey);

  await page.getByLabel('历史节点名称').fill('排队中的写入');
  const save = page.getByRole('button', { name: '保存历史节点' });
  await save.click();
  await expect(save).toBeDisabled();
  await expect.poll(() => page.evaluate(async key =>
    (await navigator.locks.query()).pending?.filter(lock => lock.name === key).length, libraryKey)).toBe(1);
  expect(await archiveRevision(page)).toBe(originalRevision);
  await other.evaluate(({ name, store, key, channelName }) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open(name);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const transaction = db.transaction(store, 'readwrite');
      const archive = transaction.objectStore(store);
      const request = archive.get(key);
      const revision = crypto.randomUUID();
      request.onsuccess = () => {
        const current = request.result;
        archive.put({ ...current, revision, references: { ...current.references, activeId: undefined } }, key);
      };
      transaction.onabort = () => { db.close(); reject(transaction.error); };
      transaction.oncomplete = () => {
        db.close();
        const channel = new BroadcastChannel(channelName);
        channel.postMessage(revision);
        channel.close();
        resolve();
      };
    };
  }), { ...archiveLocation, channelName: archiveChannelName });
  await expect(select).toHaveValue('');
  await other.evaluate(() => document.dispatchEvent(new Event('release-test-lock')));
  await expect(page.getByRole('alert')).toContainText('其他标签页刚更新了存档');
  await select.selectOption(originalId);
  await expect(page.getByText('暂无历史节点。')).toBeVisible();
});

test('same-tick submissions queue only one write and a later write can use the saved result', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '打开演示项目' }).click();
  const name = page.getByLabel('历史节点名称');
  const save = page.getByRole('button', { name: '保存历史节点' });
  await name.fill('第一次保存');
  await save.evaluate(button => {
    const form = button.closest('form')!;
    for (let click = 0; click < 2; click++) {
      form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true }));
    }
  });
  await expect(page.getByText('第一次保存', { exact: true })).toHaveCount(1);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await name.fill('第二次保存');
  await save.click();
  await expect(page.getByText('第二次保存', { exact: true })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  const saved = parseBackup(JSON.parse((await downloadBackup(page)).buffer.toString()));
  expect(saved.projects[0].checkpoints?.map(node => node.name)).toEqual(['第一次保存', '第二次保存']);
});
