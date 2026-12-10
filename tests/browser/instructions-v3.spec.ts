import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { parseCatalog, parseModel } from '../../src/pilot/model';
import { createProject, currentVersion, libraryKey, revise } from '../../src/pilot/project';
import { archiveRevision } from './archive-support';

const fixture = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const demo = fixture('../../src/pilot/fixtures/mini-display.json');
const demoCatalog = fixture('../../src/pilot/fixtures/demo-catalog.json');

test('preview is read-only and layout edits fork a downloaded version', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '打开演示项目' }).click();
  await expect(page.getByRole('button', { name: 'A4 预览' })).toBeEnabled();
  const before = await archiveRevision(page);
  expect(before).toBeTruthy();
  await page.getByRole('button', { name: 'A4 预览' }).click();
  const dialog = page.getByRole('dialog', { name: 'A4 说明书预览' });
  await expect(dialog.getByText('第 1 步', { exact: true })).toBeVisible();
  await dialog.getByLabel('灰度预览').check();
  await expect(dialog.locator('.gray canvas')).toBeVisible();
  await dialog.getByRole('button', { name: '下一页' }).click();
  await expect(dialog.getByText('第 2 步', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  expect(await archiveRevision(page)).toBe(before);

  await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '导出 试拼稿 PDF' }).click()]);
  await page.getByRole('button', { name: '版面', exact: true }).click();
  await page.getByLabel('本步提示').fill('从底板左侧开始。');
  await page.getByLabel('主图视角').selectOption('side');
  await page.getByLabel('本步独占一页').check();
  await page.getByRole('button', { name: '保存本步版面' }).click();
  await expect(page.getByText(/V002 · 未导出草稿/)).toBeVisible();
  await expect(page.getByRole('button', { name: '正式发布' })).toBeDisabled();
  await page.reload();
  await page.getByRole('button', { name: '版面', exact: true }).click();
  await expect(page.getByLabel('本步提示')).toHaveValue('从底板左侧开始。');
  await expect(page.getByLabel('主图视角')).toHaveValue('side');
  await page.getByLabel('查看版本').selectOption('1');
  await expect(page.getByText(/V001 · 试拼稿已导出/)).toBeVisible();
  await expect(page.getByLabel('本步提示')).toBeDisabled();
});

test('a download that fails to start leaves the draft editable', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '打开演示项目' }).click();
  await page.evaluate(() => { URL.createObjectURL = () => { throw new Error('测试下载失败'); }; });
  await page.getByRole('button', { name: '导出 BOM CSV' }).click();
  await expect(page.getByRole('alert')).toContainText('测试下载失败');
  await expect(page.getByText(/V001 · 未导出草稿/)).toBeVisible();
  await page.reload();
  await expect(page.getByText(/V001 · 未导出草稿/)).toBeVisible();
});

test('same-tick PDF clicks start only one export', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '打开演示项目' }).click();
  await page.evaluate(() => {
    const create = URL.createObjectURL;
    let pdfFiles = 0;
    URL.createObjectURL = function (file) {
      if (file instanceof Blob && file.type === 'application/pdf') {
        document.body.dataset.generatedPdfs = String(++pdfFiles);
      }
      return create.call(this, file);
    };
  });
  const pdf = page.getByRole('button', { name: '导出 试拼稿 PDF' });
  await Promise.all([page.waitForEvent('download'), pdf.evaluate(button => {
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  })]);
  await expect(pdf).toBeEnabled();
  await expect(page.locator('body')).toHaveAttribute('data-generated-pdfs', '1');
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('a page encoding failure preserves the draft and PDF export can be retried', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '打开演示项目' }).click();
  await page.evaluate(() => {
    const encode = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (callback) {
      HTMLCanvasElement.prototype.toBlob = encode;
      callback(null);
    };
  });
  const pdf = page.getByRole('button', { name: '导出 试拼稿 PDF' });
  await pdf.click();
  await expect(page.getByRole('alert')).toContainText('第 1 页图像编码失败，请重试。');
  await expect(page.getByText(/V001 · 未导出草稿/)).toBeVisible();
  await Promise.all([page.waitForEvent('download'), pdf.click()]);
  await expect(page.getByText(/V001 · 试拼稿已导出/)).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('an unwritable archive prevents downloading a draft under an unfrozen version', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '打开演示项目' }).click();
  const download = page.getByRole('button', { name: '导出 BOM CSV' });
  await expect(download).toBeEnabled();
  await page.evaluate(() => {
    IDBObjectStore.prototype.put = () => { throw new DOMException('Quota exceeded', 'QuotaExceededError'); };
    const original = URL.createObjectURL;
    URL.createObjectURL = blob => { document.body.dataset.downloadAttempted = 'yes'; return original(blob); };
  });
  await download.click();
  await expect(page.getByRole('alert')).toContainText('操作尚未保存');
  expect(await page.locator('body').getAttribute('data-download-attempted')).toBeNull();
  await expect(page.getByText(/V001 · 未导出草稿/)).toBeVisible();
});

test('legacy library stays readable and explicitly upgrades to a fresh version', async ({ page }) => {
  const legacy = {
    id: 'V2DEMO1234567890', kind: 'demo', model: demo,
    versions: [{ number: 1, steps: [['base'], ['pillar-L', 'pillar-R', 'rail'], ['cap-L', 'cap-R', 'beam'], ['lamp-L', 'lamp-R']],
      catalog: demoCatalog, reviews: [], exportedAt: '2026-12-06', instructionExportedAt: '2026-12-06' }],
  };
  await page.addInitScript(({ key, value }) => localStorage.setItem(key, JSON.stringify(value)),
    { key: libraryKey, value: { activeId: legacy.id, projects: [legacy] } });
  await page.goto('/');
  await page.getByRole('button', { name: '版面', exact: true }).click();
  await expect(page.getByText('第二版模板', { exact: true })).toBeVisible();
  await expect(page.locator('canvas[aria-label="积木 3D 模型"]')).toBeVisible();
  await page.evaluate(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    let printContext: WebGL2RenderingContext | undefined;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: unknown[]) {
      const context: unknown = Reflect.apply(getContext, this, args);
      if (context instanceof WebGL2RenderingContext) printContext = context;
      return context;
    } as typeof getContext;
    document.addEventListener('lose-test-print-context', () => {
      printContext!.getExtension('WEBGL_lose_context')!.loseContext();
    }, { once: true });
  });
  await page.getByRole('button', { name: 'A4 预览' }).click();
  const dialog = page.getByRole('dialog', { name: 'A4 说明书预览' });
  await expect(dialog.getByText('1 / 4 页', { exact: true })).toBeVisible();
  await expect(dialog.locator('canvas')).toBeVisible();
  await page.evaluate(() => document.dispatchEvent(new Event('lose-test-print-context')));
  await dialog.getByRole('button', { name: '下一页' }).click();
  await expect(dialog.getByText('2 / 4 页', { exact: true })).toBeVisible();
  expect(await dialog.locator('canvas').evaluate((canvas: HTMLCanvasElement) => {
    const pixels = canvas.getContext('2d')!.getImageData(100, 280, 1000, 650).data;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 2] > Math.max(pixels[i], pixels[i + 1]) + 25) return true;
    }
    return false;
  })).toBe(true);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '生成第三版草稿' }).click();
  await expect(page.getByText(/V002 · 未导出草稿/)).toBeVisible();
  await page.getByLabel('查看版本').selectOption('1');
  await expect(page.getByText('第二版模板', { exact: true })).toBeVisible();
  const [pdf] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '导出 试拼稿 PDF' }).click()]);
  expect((await readFile((await pdf.path())!)).subarray(0, 4).toString()).toBe('%PDF');
  await expect(page.getByLabel('查看版本')).toHaveValue('1');
});

test('A4 continuations retain long headers, tips and every card without changing step numbers', async ({ page }, testInfo) => {
  const { saveStepSettings, defaultStepSettings } = await import('../../src/pilot/instructionSettings');
  const model = parseModel({
    name: '积木长项目标题'.repeat(8) + '甲乙丙丁', schemaVersion: 1,
    parts: [demo.parts[0], {
      ...demo.parts[4], id: 'gray-test', x: 0, z: 0, y: 0, rotation: 0, color: 'S', sourceColor: 'gray',
    }, ...Array.from({ length: 36 }, (_, index) => ({
      id: `card-${index}`, type: '1x1', color: 'B', sourcePart: '来源料号示例'.repeat(5) + index,
      sourceColor: '原始颜色描述'.repeat(5), x: index % 8, z: 2 + Math.floor(index / 8), y: 0, rotation: 0,
    }))],
  });
  let project = createProject(model, parseCatalog(demoCatalog), 'demo');
  const steps = [['base'], ['gray-test'], model.parts.slice(2).map(part => part.id)];
  project = revise(project, { steps });
  const tip = Array.from({ length: 45 }, (_, index) => `第 ${index + 1} 行核对`).join('\n') + '\n最后一句检查。';
  project = revise(project, { instruction: saveStepSettings(currentVersion(project).instruction!, steps[1], {
    ...defaultStepSettings, view: 'side', solo: true, tip,
  }) });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 420, height: 850 });
  await page.addInitScript(({ key, value }) => localStorage.setItem(key, JSON.stringify(value)),
    { key: libraryKey, value: { activeId: project.id, projects: [project] } });
  await page.goto('/');
  const audit = await page.evaluate(async (project) => {
    const modulePath = '/src/pilot/instructionLayout.ts';
    const { layoutInstructions, footerY } = await import(modulePath) as typeof import('../../src/pilot/instructionLayout');
    const layout = layoutInstructions(project, project.versions[project.versions.length - 1], document.createElement('canvas').getContext('2d')!);
    return {
      title: layout.title.join(''), titleLines: layout.title.length, summaries: layout.pages.map(page => page.summary),
      blocks: layout.pages.flatMap(page => page.blocks).map(block => ({
        index: block.step.index, fits: block.y + block.height < footerY,
        cards: block.rows.flatMap(row => row.cards).map(card => card.data.partNumber), diagram: Boolean(block.diagram), notes: block.notes,
      })),
    };
  }, project);
  expect(audit.title).toBe(model.name);
  expect(audit.titleLines).toBeGreaterThan(1);
  expect(audit.blocks.every(block => block.fits)).toBe(true);
  expect(audit.blocks.filter(block => block.diagram).map(block => block.index)).toEqual([0, 1, 2]);
  expect(audit.blocks.filter(block => block.index === 2).flatMap(block => block.cards))
    .toEqual(model.parts.slice(2).map(part => part.sourcePart));
  expect(audit.blocks.filter(block => block.index === 1).flatMap(block => block.notes).join(' '))
    .toContain('最后一句检查。');
  expect(audit.summaries).toContain('第 2 步 · 续页');
  expect(audit.summaries).toContain('第 3 步 · 续页');
  expect(audit.blocks.find(block => block.index === 1)?.notes.join(' ')).toContain('本步换面');

  await page.getByRole('button', { name: 'A4 预览' }).click();
  const preview = page.getByRole('dialog', { name: 'A4 说明书预览' });
  await expect(preview.getByText(`1 / ${audit.summaries.length} 页`)).toBeVisible();
  await preview.getByRole('button', { name: '下一页' }).click();
  await expect(preview.getByText('第 2 步', { exact: true })).toBeVisible();
  await preview.getByLabel('灰度预览').check();
  await preview.screenshot({ path: testInfo.outputPath('mobile-a4-preview.png') });
  await preview.getByRole('button', { name: '关闭预览' }).click();
  const [pdf] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: '导出 试拼稿 PDF' }).click()]);
  expect((await readFile((await pdf.path())!)).subarray(0, 4).toString()).toBe('%PDF');
  await pdf.saveAs(testInfo.outputPath('layout-stress.pdf'));
  await expect(page.getByRole('button', { name: '正式发布' })).toBeDisabled();
  expect(errors).toEqual([]);
});
