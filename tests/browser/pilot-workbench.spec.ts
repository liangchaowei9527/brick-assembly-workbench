import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

test('step edits keep the WebGL canvas and current zoom while updating visible bricks', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '打开演示项目' }).click();
  await page.getByRole('button', { name: '第 2 步 3 件' }).click();
  const canvas = page.locator('canvas[aria-label="积木 3D 模型"]');
  const originalCanvas = await canvas.elementHandle();
  const initial = await canvas.screenshot();
  await page.getByRole('button', { name: '放大模型' }).click();
  await page.mouse.move(0, 0);
  await expect.poll(async () => (await canvas.screenshot()).equals(initial)).toBe(false);
  const zoomed = await canvas.screenshot();

  await page.getByRole('button', { name: '拆成两步' }).click();
  await expect(page.getByRole('region', { name: '本步新增' })).toContainText('本步新增 2 件');
  expect(await canvas.evaluate((element, original) => element === original, originalCanvas)).toBe(true);
  await expect.poll(async () => (await canvas.screenshot()).equals(zoomed)).toBe(false);

  await page.getByRole('button', { name: '与下一步合并' }).click();
  await expect(page.getByRole('region', { name: '本步新增' })).toContainText('本步新增 3 件');
  expect(await canvas.evaluate((element, original) => element === original, originalCanvas)).toBe(true);
  await expect.poll(async () => (await canvas.screenshot()).equals(zoomed)).toBe(true);

  await page.getByRole('button', { name: '当前步骤下移' }).click();
  await expect(page.getByRole('button', { name: '第 3 步 3 件' })).toHaveAttribute('aria-current', 'step');
  await page.getByLabel('移动 pillar-L 到另一步').selectOption('1');
  await expect(page.getByRole('region', { name: '选中零件' })).toContainText('第 2 步');
  expect(await canvas.evaluate((element, original) => element === original, originalCanvas)).toBe(true);
});

test('repairs a localized issue, persists the draft, and exports and publishes exactly one version', async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  await page.getByRole('button', { name: '打开演示项目' }).click();
  await expect(page.getByRole('heading', { name: '迷你展台', exact: true })).toBeVisible();
  await expect(page.locator('canvas')).toBeVisible();
  await expect(page.getByText('9/9', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '正式发布' })).toBeDisabled();
  await page.getByRole('button', { name: '载入演示顺序错误' }).click();
  await page.getByRole('button', { name: /^检查问题/ }).click();
  await expect(page.getByText('还有阻断问题。')).toBeVisible();
  await page.getByRole('button', { name: /阻断 · 第 1 步 · pillar-L/ }).click();
  await expect(page.getByRole('region', { name: '选中零件' })).toContainText('pillar-L');
  await page.getByRole('button', { name: '步骤', exact: true }).click();
  await page.getByRole('button', { name: '当前步骤下移' }).click();
  await expect(page.getByRole('region', { name: '本步新增' })).toContainText('本步新增 3 件');
  await expect(page.getByRole('button', { name: '检查问题 (0)' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: '迷你展台', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '检查问题 (0)' })).toBeVisible();
  await expect(page.getByRole('region', { name: '本步新增' })).toContainText('DEMO-BP08');

  const [pdf] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: '导出 试拼稿 PDF' }).click(),
  ]);
  const [csv] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: '导出 BOM CSV' }).click(),
  ]);
  const version = pdf.suggestedFilename().replace(/^试拼稿-|\.pdf$/g, '');
  expect(version).toMatch(/^[A-F0-9]{16}-V001$/);
  expect(csv.suggestedFilename()).toEqual(`试拼稿-${version}.csv`);
  expect((await readFile((await pdf.path())!)).subarray(0, 4).toString()).toEqual('%PDF');
  const csvText = await readFile((await csv.path())!, 'utf8');
  const lines = csvText.trim().split('\r\n');
  expect(lines).toHaveLength(7);
  expect(lines.slice(1).reduce((sum, row) => sum + Number(row.split(',')[4].replaceAll('"', '')), 0)).toEqual(9);
  expect(lines.slice(1).every(row => row.startsWith(`"${version}","试拼稿"`))).toBeTruthy();
  await pdf.saveAs(testInfo.outputPath('demo-instructions.pdf'));
  await csv.saveAs(testInfo.outputPath('demo-bom.csv'));
  await page.screenshot({ path: testInfo.outputPath('demo-workbench.png'), fullPage: true });

  await expect(page.getByRole('button', { name: '正式发布' })).toBeDisabled();
  await page.getByLabel('复搭人员').fill('模拟复搭员');
  await page.getByRole('combobox', { name: '结论', exact: true }).selectOption('revise');
  await page.getByRole('combobox', { name: '关联步骤' }).selectOption('2');
  await page.getByLabel('卡点或备注').fill('软件测试：记录第 2 步卡点。');
  await page.getByRole('button', { name: '保存复搭记录' }).click();
  await expect(page.getByText('软件测试：记录第 2 步卡点。')).toBeVisible();
  await expect(page.getByRole('button', { name: '正式发布' })).toBeDisabled();
  await page.getByLabel('复搭人员').fill('模拟复搭员');
  await page.getByRole('combobox', { name: '结论', exact: true }).selectOption('pass');
  await page.getByRole('button', { name: '保存复搭记录' }).click();
  await page.getByRole('button', { name: '正式发布' }).click();
  await expect(page.getByRole('button', { name: '导出 发布版 PDF' })).toBeVisible();
  await page.getByRole('button', { name: '第 2 步 3 件' }).click();
  await page.getByRole('button', { name: '拆成两步' }).click();
  await expect(page.getByText(/V002 · 未导出草稿/)).toBeVisible();
  await expect(page.getByRole('button', { name: '正式发布' })).toBeDisabled();
  await page.getByLabel('查看版本').selectOption('1');
  await expect(page.getByText(/V001 · 已发布/)).toBeVisible();
  await expect(page.getByText('软件测试：记录第 2 步卡点。')).toBeVisible();
  expect(errors).toEqual([]);
});

test('imports and maps a public-manual fixture and repairs ambiguous mapping on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const data = path.resolve('tests/fixtures/lego-10668-page7-prefix.json');
  await page.getByLabel('导入模型 JSON').setInputFiles(data);
  await expect(page.getByRole('button', { name: '检查问题 (5)' })).toBeVisible();
  await expect(page.getByText('0/5', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '料号目录', exact: true }).click();
  const catalogue = await readFile(path.resolve('tests/fixtures/lego-10668-test-catalog.json'), 'utf8');
  const ambiguous = JSON.parse(catalogue);
  ambiguous.push({ ...ambiguous[0], companyPart: 'TEST-WRONG' });
  await page.getByLabel('导入料号目录 JSON').setInputFiles({
    name: 'catalog.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(ambiguous)),
  });
  await expect(page.getByRole('button', { name: '检查问题 (1)' })).toBeVisible();
  await expect(page.getByText('有歧义，请选定正确映射')).toBeVisible();
  await page.locator('.instance-list li').filter({ hasText: 'TEST-B24 / LIME' }).getByRole('button', { name: '使用此映射' }).click();
  await expect(page.getByText('5/5', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '检查问题 (0)' })).toBeVisible();
  expect(await page.locator('body').evaluate(node => node.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByLabel('本地项目').selectOption('');
  await expect(page.getByRole('heading', { name: '打开一个模型开始' })).toBeVisible();
  await page.getByLabel('本地项目').selectOption({ index: 1 });
  await expect(page.getByText('5/5', { exact: true })).toBeVisible();
});

test('persists a named checkpoint and restores it as a separate editable draft', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '打开演示项目' }).click();
  await page.getByRole('button', { name: '版面', exact: true }).click();
  await page.getByLabel('本步提示').fill('核对底板朝向');
  await page.getByRole('button', { name: '保存本步版面' }).click();
  const history = page.getByRole('region', { name: '项目历史' });
  await history.getByLabel('历史节点名称').fill('确认前草稿');
  await history.getByRole('button', { name: '保存历史节点' }).click();
  await expect(history.getByText('确认前草稿', { exact: true })).toBeVisible();

  await page.getByLabel('本步提示').fill('这是后续已导出的修改');
  await page.getByRole('button', { name: '保存本步版面' }).click();
  await page.getByRole('button', { name: '步骤', exact: true }).click();
  await page.getByRole('button', { name: '第 2 步 3 件' }).click();
  await page.getByRole('button', { name: '拆成两步' }).click();
  await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: '导出 试拼稿 PDF' }).click(),
  ]);
  await page.reload();
  await expect(history.getByText('确认前草稿', { exact: true })).toBeVisible();
  await history.getByRole('button', { name: '恢复确认前草稿为新版本' }).click();
  await expect(page.getByText(/V002 · 未导出草稿/)).toBeVisible();
  await expect(page.getByRole('button', { name: '第 2 步 3 件', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '正式发布' })).toBeDisabled();
  await page.getByRole('button', { name: '版面', exact: true }).click();
  await expect(page.getByLabel('本步提示')).toHaveValue('核对底板朝向');
  await expect(page.getByLabel('本步提示')).toBeEditable();
  const [restoredPdf] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: '导出 试拼稿 PDF' }).click(),
  ]);
  const [restoredBom] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: '导出 BOM CSV' }).click(),
  ]);
  expect(restoredPdf.suggestedFilename()).toMatch(/-V002\.pdf$/);
  expect(restoredBom.suggestedFilename()).toEqual(restoredPdf.suggestedFilename().replace(/\.pdf$/, '.csv'));
  await page.getByLabel('查看版本').selectOption('1');
  await expect(page.getByText(/V001 · 试拼稿已导出/)).toBeVisible();
  await expect(page.getByLabel('本步提示')).toHaveValue('这是后续已导出的修改');
  await expect(page.getByLabel('本步提示')).toBeDisabled();
});
