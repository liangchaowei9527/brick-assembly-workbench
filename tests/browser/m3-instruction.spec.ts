import { expect, test } from '@playwright/test';

test('the current-template preview recreates a lost offscreen context on retry', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '打开演示项目' }).click();
  await expect(page.locator('canvas[aria-label="积木 3D 模型"]')).toBeVisible();
  await page.evaluate(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    let offscreen: WebGL2RenderingContext | undefined;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: unknown[]) {
      const context: unknown = Reflect.apply(getContext, this, args);
      if (!this.isConnected && context instanceof WebGL2RenderingContext) offscreen = context;
      return context;
    } as typeof getContext;
    document.addEventListener('lose-offscreen-context', () => {
      offscreen!.getExtension('WEBGL_lose_context')!.loseContext();
    }, { once: true });
  });

  await page.getByRole('button', { name: 'A4 预览' }).click();
  const dialog = page.getByRole('dialog', { name: 'A4 说明书预览' });
  await expect(dialog.locator('canvas')).toBeVisible();
  await page.evaluate(() => document.dispatchEvent(new Event('lose-offscreen-context')));
  await dialog.getByRole('button', { name: '下一页' }).click();
  await expect(dialog.getByRole('alert')).toContainText('说明书主图暂时无法使用 WebGL');
  await dialog.getByRole('button', { name: '重试预览' }).click();
  await expect(dialog.locator('canvas')).toHaveCount(1);
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await expect(dialog.getByText('第 2 步', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('the offscreen depth buffer clips an obscured colored part behind earlier geometry', async ({ page }) => {
  await page.goto('/');
  const pixels = await page.evaluate(async () => {
    const modulePath = '/src/pilot/instructionWebGL.ts';
    const { createPrintWebGL } = await import(modulePath) as typeof import('../../src/pilot/instructionWebGL');
    const canvas = document.createElement('canvas');
    canvas.width = 360;
    canvas.height = 260;
    const context = canvas.getContext('2d')!;
    const renderer = createPrintWebGL();
    const fields = { x: 0, y: 0, z: 0, height: 3, rotation: 0 as const, sourcePart: 'test', sourceColor: 'test' };
    const target = { ...fields, id: 'slope', type: 'slope-1x2' as const, color: 'B' as const };
    // The foreground center is shifted along the front view ray and clears the slope physically.
    const blocker = { ...fields, id: 'foreground', type: '2x2' as const, color: 'W' as const, x: 1.5, y: 4.5, z: 2 };
    function count(parts: Parameters<typeof renderer.draw>[2]) {
      context.fillStyle = 'white';
      context.fillRect(0, 0, canvas.width, canvas.height);
      renderer.draw(context, { x: 0, y: 0, w: canvas.width, h: canvas.height }, parts, new Set(['slope']), 'front', [0, 0], 56);
      const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let blue = 0;
      for (let index = 0; index < data.length; index += 4) if (data[index + 2] - data[index] > 50) blue++;
      return blue;
    }
    try {
      return { visible: count([target]), gray: count([blocker]), behind: count([blocker, target]),
        reversed: count([target, blocker]) };
    } finally {
      renderer.dispose();
    }
  });
  expect(pixels.visible).toBeGreaterThan(500);
  expect(pixels.gray).toBeLessThan(10);
  expect(pixels.behind).toBeLessThan(pixels.visible * .40);
  expect(Math.abs(pixels.reversed - pixels.behind)).toBeLessThan(10);
});
