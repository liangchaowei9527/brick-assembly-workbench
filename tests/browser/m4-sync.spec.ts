import { expect, test, type Page } from '@playwright/test';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { makePanel, panelCatalog } from '../fixtures/m4-panel';
import { catalogCsv } from '../../src/pilot/catalogExchange';
import { currentVersion, versionModel } from '../../src/pilot/project';
import { parseBackup } from '../../src/pilot/projectBackup';

const python = process.env.BRICK_TEST_PYTHON || 'python';
const accounts = [
  { role: 'design', name: '测试设计员' },
  { role: 'review', name: '测试复搭员' },
  { role: 'publish', name: '测试发布员' },
].map(account => ({ ...account, token: 'M4_browser_test_key_' + account.role.repeat(5), projects: ['*'] }));

async function service(database: string) {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (typeof address !== 'object' || !address) throw new Error('Cannot reserve a loopback port.');
  const { port } = address;
  await new Promise<void>(done => server.close(() => done()));
  const origin = `http://127.0.0.1:${port}`;
  const child = spawn(python, ['-m', 'uvicorn', 'workshop.main:app', '--host', '127.0.0.1', '--port', String(port)],
    { env: { ...process.env, BRICK_PROJECT_ACCESS: JSON.stringify(accounts), BRICK_PROJECT_DB: database }, windowsHide: true });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr = (stderr + String(chunk)).slice(-5000); });
  const exit = once(child, 'exit');
  try {
    await expect.poll(async () => (await fetch(origin).catch(() => null))?.status, { timeout: 15_000 }).toBe(200);
  } catch (error) {
    child.kill();
    throw new Error(stderr || String(error), { cause: error });
  }
  return { origin, async stop() { child.kill(); await exit; } };
}

async function connect(page: Page, token: string) {
  await page.locator('summary').filter({ hasText: /^项目同步/ }).click();
  await page.getByLabel('项目访问密钥').fill(token);
  await page.getByRole('button', { name: '连接共享服务', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '已连接共享服务' })).toBeVisible();
}

async function download(page: Page, name: string, path: string) {
  const failure = page.getByRole('alert').filter({ hasText: /.+/ });
  const [file] = await Promise.all([
    Promise.race([
      page.waitForEvent('download', { timeout: 200_000 }),
      failure.waitFor({ state: 'visible', timeout: 200_000 }).then(async () => {
        throw new Error(`共享下载失败 (${name})：${await failure.first().textContent()}`);
      }),
    ]),
    page.getByRole('button', { name, exact: true }).click(),
  ]);
  await file.saveAs(path);
  return file.suggestedFilename();
}

test('edits an MPD and transfers the same version from design to review to publishing', async ({ browser }, info) => {
  test.setTimeout(280_000);
  const modules = process.env.BRICK_M4_LARGE === '1' ? 8 : 2;
  const count = modules * 129 + 1;
  const workingDir = info.outputPath('service');
  const artifacts = process.env.BRICK_M4_ARTIFACTS ? resolve(process.env.BRICK_M4_ARTIFACTS) : info.outputDir;
  await mkdir(artifacts, { recursive: true });
  await mkdir(workingDir, { recursive: true });
  const app = await service(join(workingDir, 'projects.sqlite3'));
  const design = await browser.newPage({ reducedMotion: 'reduce' });
  const review = await browser.newPage({ reducedMotion: 'reduce' });
  const publisher = await browser.newPage({ reducedMotion: 'reduce' });
  const pageErrors: string[] = [];
  for (const page of [design, review, publisher]) page.on('pageerror', error => pageErrors.push(error.message));
  try {
    const designStart = performance.now();
    await design.goto(app.origin);
    await design.getByLabel('导入模型 JSON / LDraw').setInputFiles({
      name: '展陈拼板.mpd', mimeType: 'text/plain', buffer: Buffer.from(makePanel(modules)),
    });
    await expect(design.getByRole('heading', { name: '展陈拼板', exact: true })).toBeVisible();
    await design.getByRole('button', { name: '料号目录', exact: true }).click();
    await design.getByLabel('导入料号目录 JSON').setInputFiles({
      name: '料号目录.csv', mimeType: 'text/csv', buffer: Buffer.from(catalogCsv(panelCatalog)),
    });
    await expect(design.getByText(`${count}/${count}`, { exact: true })).toBeVisible();
    const spreadsheetPath = join(workingDir, '目录往返.xlsx');
    const [spreadsheet] = await Promise.all([
      design.waitForEvent('download'), design.getByRole('button', { name: '导出目录 Excel', exact: true }).click(),
    ]);
    await spreadsheet.saveAs(spreadsheetPath);
    await design.getByLabel('导入料号目录 JSON').setInputFiles(spreadsheetPath);
    await expect(design.getByRole('status').filter({ hasText: '料号目录已保存' })).toBeVisible();
    await expect(design.getByText(`${count}/${count}`, { exact: true })).toBeVisible();
    await design.getByRole('button', { name: '步骤', exact: true }).click();
    const list = design.getByRole('list', { name: '步骤列表' });
    const mountedRows = await list.getByRole('button').count();
    expect(mountedRows).toBeLessThanOrEqual(16);
    const planStart = performance.now();
    await design.getByRole('button', { name: '重新生成步骤' }).click();
    await expect(design.getByLabel('空间排步预览')).toContainText(`调整为 ${modules * 33 + 1} 步`);
    const planMs = Math.round(performance.now() - planStart);
    await design.getByRole('button', { name: '应用空间排步' }).click();
    await expect(design.getByLabel('空间排步预览')).toHaveCount(0);
    await design.getByLabel('子组件定义').selectOption({ label: 'panel.ldr' });
    await expect(list.getByRole('button', { name: /^第 2 步/ })).toHaveAttribute('aria-current', 'step');
    const canvas = design.locator('canvas[aria-label="积木 3D 模型"]');
    await canvas.scrollIntoViewIfNeeded();
    const box = (await canvas.boundingBox())!;
    expect(box?.width).toBeGreaterThan(0);
    await design.keyboard.down('Shift');
    await design.mouse.move(box.x + 3, box.y + 3);
    await design.mouse.down();
    await design.mouse.move(box.x + box.width - 3, box.y + box.height - 3, { steps: 4 });
    await design.mouse.up();
    await design.keyboard.up('Shift');
    await expect(design.getByText('已多选 4 件', { exact: true })).toBeVisible();
    const batchStart = performance.now();
    await design.getByLabel('批量归入步骤').selectOption({ label: '第 3 步' });
    await expect(design.getByRole('region', { name: '本步新增' })).toContainText('本步新增 8 件');
    const batchMs = Math.round(performance.now() - batchStart);
    await design.getByLabel('子组件定义').selectOption('');
    if (modules === 8) {
      await design.getByLabel('分包筛选').selectOption({ label: '4号袋' });
      await expect(list.getByRole('button', { name: /^第 198 步/ })).toHaveAttribute('aria-current', 'step');
      await design.getByLabel('分包筛选').selectOption('');
    }
    await design.getByLabel('试点搭建进度').press('End');
    await design.getByRole('button', { name: '版面', exact: true }).click();
    await design.getByLabel('本步提示').fill('模拟验收。请从上方对齐末块薄板定位，并确认占位件之间的间隙。');
    await design.getByRole('button', { name: '保存本步版面' }).click();
    await expect(design.getByRole('status').filter({ hasText: '版面已保存' })).toBeVisible();
    await connect(design, accounts[0].token);
    const [created] = await Promise.all([
      design.waitForResponse(response => response.request().method() === 'PUT' && response.url().includes('/api/projects/')),
      design.getByRole('button', { name: '将当前项目加入同步' }).click(),
    ]);
    expect(created.status()).toBe(201);
    const detail = await created.json();
    const payloadBytes = created.request().postDataBuffer()?.byteLength ?? 0;
    const project = parseBackup(detail.archive).projects[0];
    const version = currentVersion(project);
    expect(version.steps).toHaveLength(modules * 33);
    expect(new Set(version.steps.flat())).toEqual(new Set(versionModel(project).parts.map(part => part.id)));
    expect(versionModel(project).bags).toHaveLength(Math.ceil(modules / 2));
    const startPdf = performance.now();
    const fileSuffix = `${project.id}-V001`;
    const pdfPath = join(artifacts, '展陈拼板-试拼稿.pdf');
    const csvPath = join(artifacts, '展陈拼板-BOM.csv');
    expect(await download(design, '导出或下载共享试拼稿 PDF', pdfPath)).toContain(fileSuffix);
    const pdfMs = Math.round(performance.now() - startPdf);
    expect(await download(design, '导出或下载共享 BOM CSV', csvPath)).toContain(fileSuffix);
    const csv = await readFile(csvPath, 'utf8');
    expect(csv).toContain(`"0002","红色","${modules * 112}"`);
    expect(csv).toContain(`"0003A","黄色","${modules * 16}"`);
    expect(csv).toContain(`"0001","绿色","${modules}"`);
    expect(csv).toContain('"0004","蓝色","1"');

    await review.goto(app.origin);
    await connect(review, accounts[1].token);
    await review.getByRole('button', { name: '打开共享项目' }).click();
    await expect(review.getByRole('heading', { name: '展陈拼板', exact: true })).toBeVisible();
    await expect(review.getByRole('button', { name: '重新生成步骤' })).toBeDisabled();
    const reviewPdf = join(workingDir, 'review.pdf');
    const reviewBom = join(workingDir, 'review.csv');
    expect(await download(review, '下载共享试拼稿 PDF', reviewPdf)).toContain(fileSuffix);
    expect(await download(review, '下载共享 BOM CSV', reviewBom)).toContain(fileSuffix);
    const canonicalPdf = await readFile(pdfPath);
    expect((await readFile(reviewPdf)).equals(canonicalPdf)).toBe(true);
    expect(await readFile(reviewBom, 'utf8')).toBe(csv);
    await expect(review.getByLabel('复搭人员')).toHaveValue('测试复搭员');
    await review.getByLabel('结论').selectOption('pass');
    for (const checkbox of await review.locator('input[name="confirmed"]').all()) await checkbox.check();
    await review.getByRole('button', { name: '保存复搭记录' }).click();
    await expect(review.getByText(/通过 · 测试复搭员/)).toBeVisible();

    await publisher.goto(app.origin);
    await connect(publisher, accounts[2].token);
    await publisher.getByRole('button', { name: '打开共享项目' }).click();
    await publisher.getByRole('button', { name: '正式发布' }).click();
    await expect(publisher.getByText(/已于 .* 发布。/)).toBeVisible();
    if (modules === 2) {
      const releaseBom = join(artifacts, '展陈拼板-发布版-BOM.csv');
      expect(await download(publisher, '导出发布版 BOM CSV', releaseBom)).toBe(`发布版-${fileSuffix}.csv`);
      expect(await readFile(releaseBom, 'utf8')).toBe(csv.replaceAll('试拼稿', '发布版'));
      const releasePdf = join(artifacts, '展陈拼板-发布版.pdf');
      expect(await download(publisher, '导出发布版 PDF', releasePdf)).toBe(`发布版-${fileSuffix}.pdf`);
      const proof: { text: string }[] = JSON.parse(execFileSync(python, ['tests/browser/pdf_inspect.py', releasePdf], { encoding: 'utf8' }));
      expect(proof[0].text).toContain('发布版');
      expect(proof[0].text).toContain(fileSuffix);
    }

    await design.context().setOffline(true);
    await design.getByLabel('本步提示').fill('保留断网后的本地草稿修改。');
    await design.getByRole('button', { name: '保存本步版面' }).click();
    await expect(design.locator('summary').filter({ hasText: '有待上传改动' })).toBeVisible();
    await design.getByRole('button', { name: '上传草稿改动' }).click();
    await expect(design.getByRole('alert').filter({ hasText: '连接共享服务失败' })).toBeVisible();
    await design.context().setOffline(false);
    await design.getByRole('button', { name: '上传草稿改动' }).click();
    await expect(design.getByRole('alert').filter({ hasText: '共享项目已更新' })).toBeVisible();
    await design.getByRole('button', { name: '保留本地副本并刷新' }).click();
    await expect(design.getByText(/已于 .* 发布。/)).toBeVisible();
    const localOptions = design.getByLabel('本地项目').locator('option');
    await expect(localOptions).toHaveCount(3);
    await design.getByLabel('本地项目').selectOption({ index: 2 });
    await expect(design.getByRole('status').filter({ hasText: '已打开本地项目。' })).toBeVisible();
    const copyProgress = design.getByLabel('试点搭建进度');
    await copyProgress.press('End');
    await expect(copyProgress).toHaveValue(String(version.steps.length - 1));
    await design.getByRole('button', { name: '版面', exact: true }).click();
    await expect(design.getByLabel('本步提示')).toHaveValue('保留断网后的本地草稿修改。');

    const checked: { text: string }[] = JSON.parse(execFileSync(python, ['tests/browser/pdf_inspect.py', pdfPath],
      { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }));
    expect(checked[0].text).toContain(fileSuffix);
    expect(checked.some(page => page.text.includes('子步骤') && page.text.includes('foundation.ldr'))).toBe(true);
    expect(checked.some(page => page.text.includes('分包') && page.text.includes('1号袋'))).toBe(true);
    expect(checked.at(-1)!.text).toContain('模拟验收');
    expect(pageErrors).toEqual([]);
    const metrics = {
      id: project.id, version: version.number, pieces: count, bags: Math.ceil(modules / 2), steps: version.steps.length,
      mountedRows, planMs, batchMs, uploadBytes: payloadBytes, pdfPages: checked.length, pdfBytes: canonicalPdf.length, pdfMs,
      totalMs: Math.round(performance.now() - designStart),
    };
    console.info('M4 browser', metrics);
    await writeFile(join(artifacts, 'M4-指标.json'), JSON.stringify(metrics, null, 2), 'utf8');
  } finally {
    await Promise.all([design, review, publisher].map(page => page.context().close()));
    await app.stop();
  }
});
