import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { makeLargeMpd } from '../fixtures/m2-ldraw';
import { archiveRevision } from './archive-support';

const sourceParts = [['3001', '4'], ['3020', '71'], ['3069b', '14'], ['unknown-fixture', '1']];
const catalog = sourceParts.map(([sourcePart, sourceColor], index) => ({
  sourcePart, sourceColor, companyPart: `PART-${index + 1}`, companyColor: `COLOR-${sourceColor}`,
}));

async function importMpd(page: Page, model: string) {
  const input = page.getByLabel('导入模型 JSON / LDraw');
  await expect(input).toBeEnabled();
  const start = performance.now();
  await input.setInputFiles({ name: 'mixed.mpd', mimeType: 'text/plain', buffer: Buffer.from(model) });
  await expect(page.getByRole('heading', { name: 'main', exact: true })).toBeVisible();
  return start;
}

test('maps and edits a mixed MPD, syncs another tab, then exports matching A4 PDF and BOM', async ({ page }) => {
  test.setTimeout(60_000);
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto('/');
  await importMpd(page, makeLargeMpd(2, 1));
  await expect(page.getByRole('region', { name: '本步新增' })).toContainText('1号袋 · module.ldr');
  const other = await page.context().newPage();
  await other.goto('/');
  await expect(other.getByText('0/8', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '料号目录', exact: true }).click();
  await page.getByLabel('导入料号目录 JSON').setInputFiles({
    name: 'catalog.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(catalog)),
  });
  await expect(page.getByText('8/8', { exact: true })).toBeVisible();
  await expect(other.getByText('8/8', { exact: true })).toBeVisible();
  await expect(other.getByRole('status')).toContainText('同步');

  await page.getByRole('button', { name: /检查问题/ }).click();
  await expect(page.getByText('装入方式需要人工确认。').first()).toBeVisible();
  await page.getByRole('button', { name: '步骤', exact: true }).click();
  const steps = page.getByRole('list', { name: '步骤列表' });
  const before = await steps.getByRole('button').count();
  await page.getByRole('button', { name: '与下一步合并' }).click();
  await expect(steps.getByRole('button')).toHaveCount(before - 1);
  await page.reload();
  await expect(steps.getByRole('button')).toHaveCount(before - 1);
  await expect(page.getByText('8/8', { exact: true })).toBeVisible();
  await expect(page.locator('canvas[aria-label="积木 3D 模型"]')).toBeVisible();

  await page.getByRole('button', { name: 'A4 预览' }).click();
  await expect(page.getByRole('dialog', { name: 'A4 说明书预览' }).locator('canvas')).toBeVisible();
  await page.keyboard.press('Escape');
  const [pdf] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: '导出 试拼稿 PDF' }).click(),
  ]);
  const [csv] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: '导出 BOM CSV' }).click(),
  ]);
  expect(csv.suggestedFilename()).toBe(pdf.suggestedFilename().replace(/\.pdf$/, '.csv'));
  expect((await readFile((await pdf.path())!)).subarray(0, 4).toString()).toBe('%PDF');
  const rows = (await readFile((await csv.path())!, 'utf8')).trim().split('\r\n').slice(1);
  expect(rows).toHaveLength(4);
  for (const entry of catalog) expect(rows.join('\n')).toContain(`"${entry.companyPart}","${entry.companyColor}","2","已匹配"`);
  expect(pageErrors).toEqual([]);
});

test('persists 1,536 imported parts and recovers the same version after reloading Edge', async ({ page }) => {
  await page.goto('/');
  const start = await importMpd(page, makeLargeMpd());
  await expect(page.getByText('0/1536', { exact: true })).toBeVisible();
  const revision = await archiveRevision(page);
  expect(revision).toBeTruthy();
  const importSettled = performance.now();
  await page.reload();
  await expect(page.getByText('0/1536', { exact: true })).toBeVisible();
  expect(await archiveRevision(page)).toBe(revision);
  console.info(`M2 UI import and IndexedDB save ${(importSettled - start).toFixed(0)} ms, Edge reload ${(performance.now() - importSettled).toFixed(0)} ms`);
});
