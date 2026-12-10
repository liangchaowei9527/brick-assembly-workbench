import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseModel } from '../../src/pilot/model';
import { defaultStepSettings, type InstructionSettings } from '../../src/pilot/instructionSettings';
import { createProject, revise, versionLabel, currentVersion } from '../../src/pilot/project';
import { encodeBackup } from '../../src/pilot/projectBackup';

const name = '积木展墙印刷验收';
const stepCount = 150;
const centre = 75;
const material = (index: number) => `WALL-${String(index).padStart(2, '0')}`;
const tip = (step: number) => `展墙装配核对第${step}组，请按照图示放置。`;
// Keep the workbench download below about 82 KiB per page at 150 pages.
const sizeBudget = 12 * 1024 * 1024;
const pdfFont = '**/fonts/NotoSansCJKsc-Regular.otf';

function makeProject() {
  let position = 0;
  const groups = Array.from({ length: stepCount }, (_, index) =>
    Array.from({ length: index + 1 === centre ? 24 : 4 }, (_, card) => {
      const slot = position++;
      return {
        id: `wall-${slot}`, type: '2x2', rotation: 0, x: slot % 8 * 2,
        z: Math.floor(slot / 8) % 4 * 2, y: Math.floor(slot / 32),
        sourcePart: material(index + 1 === centre ? card : 0), sourceColor: 'blue', color: 'B',
      };
    }));
  const model = parseModel({ name, schemaVersion: 1, parts: groups.flat() });
  const catalog = Array.from({ length: 24 }, (_, index) => ({
    sourcePart: material(index), sourceColor: 'blue', companyPart: material(index), companyColor: 'BLU-01',
  }));
  const steps = groups.map(group => group.map(part => part.id));
  const instruction: InstructionSettings = {
    template: 'illustrated-v3', pending: [], steps: steps.map((ids, index) => ({
      ...defaultStepSettings, ids, solo: true, local: 'hide', tip: tip(index + 1),
    })),
  };
  const project = revise(createProject(model, catalog, 'import'), { steps });
  return revise(project, { instruction });
}

type InspectedPage = {
  width: number; height: number; text: string; imageDpi: number[]; rectangles: number; embeddedUnicodeFonts: string[];
};

test('workbench downloads 150+ A4 pages with searchable Chinese, vector layout, and matching BOM', async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  const project = makeProject();
  const version = versionLabel(project, currentVersion(project));
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  const backup = page.getByLabel('导入项目备份');
  await expect(backup).toBeEnabled();
  await backup.setInputFiles({ name: '展墙.json', mimeType: 'application/json',
    buffer: Buffer.from(encodeBackup({ activeId: project.id, projects: [project] })) });
  await expect(page.getByRole('heading', { name })).toBeVisible();
  await page.getByRole('button', { name: 'A4 预览' }).click();
  const preview = page.getByRole('dialog', { name: 'A4 说明书预览' });
  const counter = preview.getByText(/^1 \/ \d+ 页$/);
  await expect(counter).toBeVisible();
  const expectedPages = Number((await counter.textContent())?.match(/\/ (\d+)/)?.[1]);
  expect(expectedPages).toBeGreaterThan(stepCount);
  await expect(preview.locator('canvas')).toBeVisible();
  await page.keyboard.press('Escape');

  const cdp = await page.context().newCDPSession(page);
  const heapBefore = await cdp.send('Runtime.getHeapUsage');
  let heapPeak = heapBefore.usedSize;
  let backingPeak = heapBefore.backingStorageSize ?? 0;
  const sample = setInterval(() => {
    void cdp.send('Runtime.getHeapUsage').then(data => {
      heapPeak = Math.max(heapPeak, data.usedSize);
      backingPeak = Math.max(backingPeak, data.backingStorageSize ?? 0);
    }, () => undefined);
  }, 300);
  const started = performance.now();
  const pdfFile = testInfo.outputPath('wall-a4.pdf');
  try {
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 210_000 }),
      page.getByRole('button', { name: '导出 试拼稿 PDF' }).click(),
    ]);
    expect(download.suggestedFilename()).toBe(`试拼稿-${version}.pdf`);
    await download.saveAs(pdfFile);
  } finally {
    clearInterval(sample);
    await cdp.detach();
  }
  const elapsed = performance.now() - started;
  const { size } = await stat(pdfFile);
  const inspect = fileURLToPath(new URL('pdf_inspect.py', import.meta.url));
  const checked = JSON.parse(execFileSync(process.env.BRICK_TEST_PYTHON || 'python', [inspect, pdfFile], {
    encoding: 'utf8', maxBuffer: 4 * 1024 * 1024,
  })) as InspectedPage[];
  const dpi = checked.flatMap(info => info.imageDpi);
  const metrics = { pages: checked.length, bytes: size, elapsedMs: Math.round(elapsed),
    bytesPerPage: Math.round(size / checked.length), jsHeapBeforeBytes: heapBefore.usedSize,
    sampledPeakJsHeapBytes: heapPeak, sampledPeakBackingStorageBytes: backingPeak, minImageDpi: Math.min(...dpi) };
  await testInfo.attach('PDF metrics', { contentType: 'application/json', body: JSON.stringify(metrics, null, 2) });
  console.info('M3 PDF', metrics);
  expect(checked).toHaveLength(expectedPages);
  expect(size).toBeLessThanOrEqual(sizeBudget);
  expect(dpi.length).toBeGreaterThanOrEqual(stepCount);
  expect(Math.min(...dpi)).toBeGreaterThanOrEqual(300);

  const allText = checked.map((info, pageIndex) => {
    expect(info.width).toBeCloseTo(595.28, 0);
    expect(info.height).toBeCloseTo(841.89, 0);
    expect(info.rectangles).toBeGreaterThan(0);
    expect(info.embeddedUnicodeFonts.length).toBeGreaterThan(0);
    expect(info.text).toContain(name);
    expect(info.text).toContain(version);
    expect(info.text).toContain('试拼稿');
    expect(info.text).toContain(`${pageIndex + 1} / ${expectedPages}`);
    return info.text;
  });
  expect(allText[0]).toContain(tip(1));
  expect(allText[0]).toContain('WALL-00');
  expect(allText.at(-1)).toContain(tip(stepCount));
  const pageByStep = Array.from({ length: stepCount }, (_, index) => allText.findIndex(text => text.includes(tip(index + 1))));
  expect(pageByStep).toEqual([...new Set(pageByStep)].sort((a, b) => a - b));
  expect(pageByStep[0]).toBe(0);
  for (const [index, pageIndex] of pageByStep.entries()) {
    expect(allText[pageIndex]).toMatch(new RegExp(`(?:^|\\n)${index + 1}(?:\\s|$)`));
    expect(allText[pageIndex]).toContain(`本步取件 ${index + 1 === centre ? 24 : 4} 件`);
  }
  const middlePages = allText.slice(pageByStep[centre - 2] + 1, pageByStep[centre - 1] + 1);
  expect(middlePages.length).toBeGreaterThan(1);
  expect(middlePages.at(-1)).toContain('续页');
  for (let card = 0; card < 24; card++) expect(middlePages.join('\n')).toContain(material(card));

  const [csv] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: '导出 BOM CSV' }).click(),
  ]);
  expect(csv.suggestedFilename()).toBe(`试拼稿-${version}.csv`);
  const csvFile = testInfo.outputPath('wall-bom.csv');
  await csv.saveAs(csvFile);
  const rows = (await readFile(csvFile, 'utf8')).trim().split('\r\n').slice(1);
  expect(rows).toHaveLength(24);
  for (let card = 0; card < 24; card++) {
    const quantity = card === 0 ? 4 * (stepCount - 1) + 1 : 1;
    expect(rows).toContain(`"${version}","试拼稿","${material(card)}","BLU-01","${quantity}","已匹配","",""`);
  }
  await expect(page.getByText(/V001 · 试拼稿已导出/)).toBeVisible();
  await expect(page.getByRole('button', { name: '正式发布' })).toBeDisabled();
  expect(errors).toEqual([]);
});

test('PDF generation and download-start failures leave the draft unfrozen and retryable', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/');
  await page.getByRole('button', { name: '打开演示项目' }).click();
  await page.route(pdfFont, route => route.abort(), { times: 1 });
  const button = page.getByRole('button', { name: '导出 试拼稿 PDF' });
  await button.click();
  await expect(page.getByRole('alert')).toContainText(/字体|重试/);
  await expect(page.getByText(/V001 · 未导出草稿/)).toBeVisible();

  await page.evaluate(() => {
    const create = URL.createObjectURL;
    URL.createObjectURL = function (file) {
      if (file instanceof Blob && file.type === 'application/pdf'
        && document.body.dataset.pdfFailed !== 'yes') {
        document.body.dataset.pdfFailed = 'yes';
        throw new Error('测试 PDF 下载未启动');
      }
      return create(file);
    };
  });
  await button.click();
  await expect(page.getByRole('alert')).toContainText('测试 PDF 下载未启动', { timeout: 30_000 });
  await expect(page.getByText(/V001 · 未导出草稿/)).toBeVisible();
  await page.reload();
  await expect(page.getByText(/V001 · 未导出草稿/)).toBeVisible();
  await Promise.all([page.waitForEvent('download'), button.click()]);
  await expect(page.getByText(/V001 · 试拼稿已导出/)).toBeVisible();
});

test('a PDF export waiting on its font rejects a draft changed in another tab', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/');
  await page.getByRole('button', { name: '打开演示项目' }).click();
  const other = await page.context().newPage();
  await other.goto('/');
  await expect(other.getByText(/V001 · 未导出草稿/)).toBeVisible();

  let downloaded = false;
  page.on('download', () => { downloaded = true; });
  let releaseFont!: () => void;
  const gate = new Promise<void>(resolve => { releaseFont = resolve; });
  await page.route(pdfFont, async route => {
    await gate;
    await route.continue();
  }, { times: 1 });
  const button = page.getByRole('button', { name: '导出 试拼稿 PDF' });
  try {
    await Promise.all([page.waitForRequest(pdfFont), button.click()]);
    await other.getByRole('button', { name: '版面', exact: true }).click();
    await other.getByLabel('本步提示').fill('另一个标签页已更新底板提示。');
    await other.getByRole('button', { name: '保存本步版面' }).click();
    await expect(page.getByText('项目已与此浏览器的其他标签页同步。')).toBeVisible();
  } finally {
    releaseFont();
    await other.close();
  }
  await expect(page.getByRole('alert')).toContainText('其他标签页刚更新了存档', { timeout: 30_000 });
  await expect(page.getByText(/V001 · 未导出草稿/)).toBeVisible();
  expect(downloaded).toBe(false);
  await page.getByRole('button', { name: '版面', exact: true }).click();
  await expect(page.getByLabel('本步提示')).toHaveValue('另一个标签页已更新底板提示。');
  await Promise.all([page.waitForEvent('download'), button.click()]);
  await expect(page.getByText(/V001 · 试拼稿已导出/)).toBeVisible();
});
