import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import type { Assembly } from '../../src/assembly';

async function openPhotoWorkspace(page: import('@playwright/test').Page) {
  await page.goto('/');
  await page.getByRole('button', { name: '照片创意与样例' }).click();
}

test('offline samples, playback, seek, orbit and brick inspection', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/generate', route => route.abort());
  await openPhotoWorkspace(page);
  const viewport = page.locator('canvas');
  const slider = page.getByRole('slider', { name: '搭建进度' });
  await expect(page.getByRole('heading', { name: '小屋', exact: true })).toBeVisible();
  await expect(viewport).toBeVisible();
  const end = Number(await slider.getAttribute('max'));
  expect(end).toBeGreaterThan(1);
  await expect(slider).toHaveValue(String(end));

  await page.getByRole('button', { name: '上一步' }).click();
  await expect(slider).toHaveValue(String(end - 1));
  await page.getByRole('button', { name: '下一步' }).click();
  await expect(slider).toHaveValue(String(end));
  await page.getByRole('button', { name: '播放', exact: true }).click();
  await expect(slider).toHaveValue('0');
  await expect(slider).toHaveValue('1', { timeout: 4000 });
  await page.getByRole('button', { name: '暂停' }).click();

  await slider.focus();
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowLeft');
  await page.getByRole('button', { name: '播放', exact: true }).click();
  await expect(slider).toHaveValue(String(end));
  await expect(page.getByRole('button', { name: '播放', exact: true })).toBeVisible();

  await slider.focus();
  await page.keyboard.press('Home');
  await expect(slider).toHaveValue('0');
  await page.getByRole('button', { name: '当前步骤' }).click();
  await expect(page.getByRole('row', { name: /8×8 底板/ })).toBeVisible();
  await page.getByRole('button', { name: '重置视角' }).click();
  const bounds = (await viewport.boundingBox())!;
  await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height * 0.62);
  await expect(page.getByText('加入步骤', { exact: true })).toBeVisible();
  await expect(page.getByText('第 0 步', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: '小鸭', exact: true }).click();
  await expect(page.getByRole('heading', { name: '小鸭', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '机器人', exact: true }).click();
  await expect(page.getByRole('heading', { name: '机器人', exact: true })).toBeVisible();
  const before = await viewport.screenshot();
  await page.mouse.move(bounds.x + bounds.width * 0.5, bounds.y + bounds.height * 0.45);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * 0.62, bounds.y + bounds.height * 0.49, { steps: 5 });
  await page.mouse.up();
  expect((await viewport.screenshot()).equals(before)).toBe(false);
  const afterDrag = await viewport.screenshot();
  await page.getByRole('button', { name: '放大模型' }).click();
  expect((await viewport.screenshot()).equals(afterDrag)).toBe(false);
  expect(errors).toEqual([]);
});

test('mobile workbench fits the viewport with reachable controls', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openPhotoWorkspace(page);
  await expect(page.getByRole('button', { name: '播放', exact: true })).toBeVisible();
  expect(await page.locator('body').evaluate(node => node.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole('slider', { name: '搭建进度' }).focus();
  await page.keyboard.press('Home');
  await page.getByRole('button', { name: '下一步' }).click();
  await expect(page.getByRole('slider', { name: '搭建进度' })).toHaveValue('1');
});

test('reports upload errors, keeps the preview and opens a generated assembly', async ({ page }) => {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X6BkAAAAASUVORK5CYII=', 'base64',
  );
  let requests = 0;
  await page.route('**/api/generate', async route => {
    requests += 1;
    expect(route.request().headers()['content-type']).toContain('multipart/form-data');
    if (requests <= 3) {
      const errors = [
        { status: 400, message: '图片无效，请重新选择。' },
        { status: 504, message: '本机模型推理超时。' },
        { status: 503, message: '连接不到本机模型。' },
      ];
      const { status, message } = errors[requests - 1];
      await route.fulfill({ status, json: { code: 'test', message } });
      return;
    }
    await route.fulfill({ json: {
      name: '生成测试', source: 'ai',
      parts: [
        { id: 'baseplate', type: 'baseplate', color: 'S', x: 0, y: -1, z: 0, rotation: 0 },
        { id: 'brick-001', type: '1x1', color: 'R', x: 3, y: 0, z: 3, rotation: 0 },
      ],
      steps: [{ index: 0, partIds: ['baseplate'] }, { index: 1, partIds: ['brick-001'] }],
      billOfMaterials: [{ type: 'baseplate', color: 'S', quantity: 1 }, { type: '1x1', color: 'R', quantity: 1 }],
    } });
  });
  await openPhotoWorkspace(page);
  await page.locator('input[type=file]').setInputFiles({ name: 'bad.txt', mimeType: 'text/plain', buffer: Buffer.from('bad') });
  await expect(page.getByRole('alert')).toContainText(/JPEG|PNG/);
  await page.locator('input[type=file]').setInputFiles({ name: 'brick.png', mimeType: 'image/png', buffer: png });
  const preview = page.getByRole('img', { name: '所选积木照片' });
  await expect(preview).toBeVisible();
  expect(requests).toBe(0);
  for (const message of ['图片无效', '推理超时', '连接不到']) {
    await page.getByRole('button', { name: '生成搭建步骤' }).click();
    await expect(page.getByRole('alert')).toContainText(message);
    await expect(preview).toBeVisible();
  }
  await page.getByRole('button', { name: '生成搭建步骤' }).click();
  await expect(page.getByRole('heading', { name: '生成测试' })).toBeVisible();
  await expect(page.getByText('本机 AI 生成')).toBeVisible();
  await expect(page.getByRole('slider')).toHaveValue('0');
  await expect(preview).toBeVisible();
});

test('keeps the current model when the photo service returns an unusable assembly', async ({ page }) => {
  await page.route('**/api/generate', route => route.fulfill({
    json: { source: 'ai', name: '缺少步骤', parts: [], steps: [], billOfMaterials: [] },
  }));
  await openPhotoWorkspace(page);
  await page.locator('input[type=file]').setInputFiles({
    name: 'brick.png', mimeType: 'image/png', buffer: Buffer.from('mock photo'),
  });
  await page.getByRole('button', { name: '生成搭建步骤' }).click();
  await expect(page.getByRole('alert')).toContainText('模型数据无效');
  await expect(page.getByRole('heading', { name: '小屋', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '生成搭建步骤' })).toBeEnabled();
});

test('restores and deletes a generated photo draft after reloading the page', async ({ page }) => {
  const samples = JSON.parse(readFileSync(new URL('../../src/samples.json', import.meta.url), 'utf8')) as Assembly[];
  const assembly = { ...samples[0], name: '历史里的积木', source: 'ai' };
  const item = { id: 42, name: assembly.name, createdAt: '2026-12-08T05:00:00Z',
    partCount: assembly.parts.length, stepCount: assembly.steps.length };
  let saved = false;
  await page.route('**/api/history?**', route => route.fulfill({
    json: { items: saved ? [item] : [], hasMore: false },
  }));
  await page.route('**/api/history/42', async route => {
    if (route.request().method() === 'DELETE') {
      saved = false;
      await route.fulfill({ status: 204 });
      return;
    }
    await route.fulfill({ json: assembly });
  });
  let generations = 0;
  await page.route('**/api/generate', route => {
    generations += 1;
    saved = true;
    return route.fulfill({ json: assembly });
  });

  await openPhotoWorkspace(page);
  const history = page.getByRole('region', { name: '生成历史' });
  await expect(history.getByText('暂无生成记录')).toBeVisible();
  await page.locator('input[type=file]').setInputFiles({
    name: 'brick.png', mimeType: 'image/png', buffer: Buffer.from('mock image'),
  });
  await page.getByRole('button', { name: '生成搭建步骤' }).click();
  await expect(history.getByRole('button', { name: /历史里的积木/ })).toHaveCount(2);
  await expect(history.getByRole('button', { name: '打开历史里的积木' }))
    .toContainText(`${assembly.steps.length - 1} 步 + 底板`);

  await openPhotoWorkspace(page);
  await expect(page.getByRole('heading', { name: '小屋', exact: true })).toBeVisible();
  await history.getByRole('button', { name: '打开历史里的积木' }).click();
  await expect(page.getByRole('heading', { name: '历史里的积木', exact: true })).toBeVisible();
  expect(generations).toBe(1);

  page.once('dialog', dialog => dialog.accept());
  await history.getByRole('button', { name: '删除历史里的积木' }).click();
  await expect(history.getByText('暂无生成记录')).toBeVisible();
});

test('uses a one-layer photo outline only after the user chooses it', async ({ page }) => {
  const samples = JSON.parse(readFileSync(new URL('../../src/samples.json', import.meta.url), 'utf8')) as Assembly[];
  const assembly = { ...samples[0], name: '爱心（轮廓平铺）', source: 'ai' };
  const requests: (string | null)[] = [];
  await page.route(url => url.pathname === '/api/generate', async route => {
    const allowFlat = new URL(route.request().url()).searchParams.get('allow_flat');
    requests.push(allowFlat);
    if (allowFlat === 'true') {
      await route.fulfill({ json: assembly });
      return;
    }
    await route.fulfill({ status: 422, json: {
      code: 'flat_outline_available', message: '无法确认立体搭法，可选择生成单层轮廓。',
    } });
  });
  await openPhotoWorkspace(page);
  const flatOption = page.getByRole('button', { name: '生成单层轮廓草案', exact: true });
  await expect(flatOption).toHaveCount(0);
  await page.locator('input[type=file]').setInputFiles({
    name: 'heart.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('test image'),
  });
  await page.getByRole('button', { name: '生成搭建步骤' }).click();
  await expect(flatOption).toBeVisible();
  await expect(page.getByRole('heading', { name: '小屋', exact: true })).toBeVisible();
  expect(requests).toEqual([null]);
  await flatOption.click();
  await expect(page.getByRole('heading', { name: assembly.name, exact: true })).toBeVisible();
  await expect(flatOption).toHaveCount(0);
  expect(requests).toEqual([null, 'true']);
});
