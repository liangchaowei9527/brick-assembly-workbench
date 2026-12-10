import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

test('imports every part from a complete published present manual and exports matching files', async ({ page }, testInfo) => {
  const fixture = new URL('../../docs/pilot/full-present/', import.meta.url);
  await page.goto('/');
  await page.getByLabel('导入模型 JSON').setInputFiles(fileURLToPath(new URL('model.json', fixture)));
  await expect(page.getByRole('heading', { name: '积木礼物盒 · 完整说明书测试' })).toBeVisible();
  await expect(page.getByRole('button', { name: '检查问题 (9)' })).toBeVisible();
  await page.getByRole('button', { name: '料号目录', exact: true }).click();
  await page.getByLabel('导入料号目录 JSON').setInputFiles(fileURLToPath(new URL('catalog.json', fixture)));
  await expect(page.getByText('9/9', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '检查问题 (0)' })).toBeVisible();
  await page.reload();
  await expect(page.getByText('9/9', { exact: true })).toBeVisible();
  await expect(page.locator('canvas')).toBeVisible();

  const steps = [
    { ids: ['red-base-left', 'red-base-right'], material: 'TEST-B24 / RED' },
    { ids: ['yellow-band-back', 'yellow-band-front'], material: 'TEST-B24 / YELLOW' },
    { ids: ['red-top-left', 'red-top-right'], material: 'TEST-B24 / RED' },
    { ids: ['yellow-knot'], material: 'TEST-B22 / YELLOW' },
    { ids: ['yellow-loop-right', 'yellow-loop-left'], material: 'TEST-B12 / YELLOW' },
  ];
  const sourceStepTotals = [4, 2, 3];
  expect([steps[0].ids.length + steps[1].ids.length, steps[2].ids.length, steps[3].ids.length + steps[4].ids.length]).toEqual(sourceStepTotals);
  const inventory = page.getByRole('region', { name: '本步新增' });
  const details = page.getByRole('region', { name: '选中零件' });
  for (const [index, step] of steps.entries()) {
    await page.getByRole('button', { name: `第 ${index + 1} 步 ${step.ids.length} 件`, exact: true }).click();
    await expect(inventory.getByRole('heading')).toHaveText(`本步新增 ${step.ids.length} 件`);
    await expect(inventory).toContainText(step.material);
    for (const id of step.ids) {
      await page.getByRole('button', { name: id, exact: true }).click();
      await expect(details).toContainText(id);
    }
    if (index <= 2) await expect(details).toContainText(`朝向 ${index === 1 ? 0 : 90}°`);
  }

  await page.getByRole('button', { name: 'A4 预览' }).click();
  const preview = page.getByRole('dialog', { name: 'A4 说明书预览' });
  await expect(preview.getByText('第 1–2 步', { exact: true })).toBeVisible();
  for (let index = 0; index < 3; index++) await preview.getByRole('button', { name: '下一页' }).click();
  await expect(preview.getByText('第 5 步', { exact: true })).toBeVisible();
  await expect(preview.getByRole('button', { name: '下一页' })).toBeDisabled();
  await page.keyboard.press('Escape');

  const [pdf] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: '导出 试拼稿 PDF' }).click(),
  ]);
  const [csv] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: '导出 BOM CSV' }).click(),
  ]);
  const version = pdf.suggestedFilename().replace(/^试拼稿-|\.pdf$/g, '');
  expect(version).toMatch(/^[A-F0-9]{16}-V001$/);
  expect(csv.suggestedFilename()).toBe(`试拼稿-${version}.csv`);
  const rows = (await readFile((await csv.path())!, 'utf8')).trim().split('\r\n').slice(1);
  expect(rows).toEqual([
    `"${version}","试拼稿","TEST-B24","RED","4","已匹配","",""`,
    `"${version}","试拼稿","TEST-B24","YELLOW","2","已匹配","",""`,
    `"${version}","试拼稿","TEST-B22","YELLOW","1","已匹配","",""`,
    `"${version}","试拼稿","TEST-B12","YELLOW","2","已匹配","",""`,
  ]);
  expect((await readFile((await pdf.path())!)).subarray(0, 4).toString()).toBe('%PDF');
  await expect(page.getByRole('button', { name: '正式发布' })).toBeDisabled();
  await pdf.saveAs(testInfo.outputPath('instructions.pdf'));
  await csv.saveAs(testInfo.outputPath('bom.csv'));
  await page.getByRole('button', { name: '第 1 步 2 件' }).click();
  await page.getByRole('button', { name: '版面', exact: true }).click();
  await page.getByLabel('本步独占一页').check();
  await page.getByRole('button', { name: '保存本步版面' }).click();
  await expect(page.getByText(/V002 · 未导出草稿/)).toBeVisible();
  await page.getByRole('button', { name: 'A4 预览' }).click();
  await expect(preview.getByText('第 1 步', { exact: true })).toBeVisible();
  await preview.getByRole('button', { name: '下一页' }).click();
  await expect(preview.getByText('第 2–3 步', { exact: true })).toBeVisible();
});
