import { expect, test, type Page } from '@playwright/test';
import { makeViewportModel, viewportModelName } from '../fixtures/m3-viewport';

type Frame = { now: number; calls: number; instancedCalls: number };

declare global {
  interface Window {
    brickViewportFrames: Frame[];
  }
}

async function instrumentViewport(page: Page) {
  await page.addInitScript(() => {
    const frames: Frame[] = [];
    window.brickViewportFrames = frames;
    let frame: Frame | undefined;
    const request = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = callback => request(now => {
      frame = { now, calls: 0, instancedCalls: 0 };
      try {
        callback(now);
      } finally {
        if (frame.calls) frames.push(frame);
        frame = undefined;
      }
    });
    const prototype = WebGL2RenderingContext.prototype;
    const drawMethods = ['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced'] as const;
    for (const method of drawMethods) {
      const draw = prototype[method] as (...args: number[]) => void;
      prototype[method] = function (this: WebGL2RenderingContext, ...args: number[]) {
        if (frame && this.canvas instanceof HTMLCanvasElement && this.canvas.getAttribute('aria-label') === '积木 3D 模型') {
          frame.calls += 1;
          if (method.endsWith('Instanced')) frame.instancedCalls += 1;
        }
        draw.apply(this, args);
      };
    }
  });
}

async function openLargeModel(page: Page) {
  await instrumentViewport(page);
  await page.goto('/');
  await page.getByLabel('导入模型 JSON / LDraw').setInputFiles({
    name: 'm3-viewport.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(makeViewportModel())),
  });
  await expect(page.getByRole('heading', { name: viewportModelName, exact: true })).toBeVisible();
  const canvas = page.locator('canvas[aria-label="积木 3D 模型"]');
  await expect(canvas).toBeVisible();
  const progress = page.getByRole('slider', { name: '试点搭建进度' });
  await progress.focus();
  await progress.press('End');
  const max = await progress.getAttribute('max');
  expect(Number(max)).toBeGreaterThan(0);
  await expect(progress).toHaveValue(max!);
  await expect.poll(() => page.evaluate(() => window.brickViewportFrames.length)).toBeGreaterThan(0);
  return canvas;
}

test('the 2,000-piece viewport stays within 20 actual WebGL draws at both zoom levels', async ({ page }) => {
  const canvas = await openLargeModel(page);
  const zoomIn = page.getByRole('button', { name: '放大模型' });
  const zoomOut = page.getByRole('button', { name: '缩小模型' });
  for (let index = 0; index < 6; index += 1) await zoomOut.click();
  const far = await page.evaluate(() => window.brickViewportFrames.at(-1)!);
  for (let index = 0; index < 10; index += 1) await zoomIn.click();
  await expect.poll(() => page.evaluate(() => window.brickViewportFrames.at(-1)!.instancedCalls)).toBeGreaterThan(far.instancedCalls);
  const near = await page.evaluate(() => window.brickViewportFrames.at(-1)!);
  expect(far.calls).toBeLessThanOrEqual(20);
  expect(near.calls).toBeLessThanOrEqual(20);
  expect(far.instancedCalls).toBeGreaterThan(0);
  expect(near.instancedCalls).toBeGreaterThan(far.instancedCalls);
  const [width, height] = await canvas.evaluate((element: HTMLCanvasElement) => [element.width, element.height]);
  console.info(`M3 viewport ${width}×${height}: far ${far.calls} calls, near ${near.calls} calls, studs restored up close`);
});

test('viewport picking maps body and stud instances and excludes later steps', async ({ page }) => {
  await page.goto('/');
  const parts = [0, 1].map(y => ({ id: y ? 'upper-brick' : 'base-brick', sourcePart: '3005',
    color: y ? 'B' : 'R', sourceColor: y ? 'blue' : 'red', type: '1x1', x: 3, z: 3, y, rotation: 0 }));
  await page.getByLabel('导入模型 JSON / LDraw').setInputFiles({ name: 'pick.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ schemaVersion: 1, name: '拾取回归', parts })) });
  const canvas = page.locator('canvas[aria-label="积木 3D 模型"]');
  await expect(canvas).toBeVisible();
  const points = await canvas.evaluate(async (element: HTMLCanvasElement) => {
    const modulePath = '/tests/fixtures/m3-viewport.ts';
    const { pickingProbe } = await import(modulePath) as typeof import('../fixtures/m3-viewport');
    return pickingProbe(element);
  });
  const selection = page.getByRole('region', { name: '选中零件' });
  await canvas.click({ position: points.lowerBody });
  await expect(selection).toContainText('base-brick');
  await expect(page.locator('body')).toHaveAttribute('data-pick-geometry', /BoxGeometry/);
  await canvas.click({ position: points.upperStud });
  await expect(selection).not.toContainText('upper-brick');
  await expect(page.locator('body')).toHaveAttribute('data-pick-geometry', '');
  await page.getByRole('slider', { name: '试点搭建进度' }).press('End');
  await canvas.click({ position: points.upperStud });
  await expect(selection).toContainText('upper-brick');
  await expect(page.locator('body')).toHaveAttribute('data-pick-geometry', 'CylinderGeometry');
});

test('hardware benchmark rotates and zooms the 2,000-piece viewport for 30 seconds', async ({ page }, testInfo) => {
  test.skip(process.env.BRICK_HARDWARE_BENCHMARK !== '1', 'Run separately with hardware acceleration');
  test.setTimeout(100_000);
  await page.setViewportSize({ width: 1440, height: 960 });
  const canvas = await openLargeModel(page);
  const device = await canvas.evaluate((element: HTMLCanvasElement) => {
    const gl = element.getContext('webgl2')!;
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    return { renderer: debug ? String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)) : '',
      browser: navigator.userAgent, width: element.width, height: element.height };
  });
  console.info('M3 hardware device', device);
  test.skip(!device.renderer || /swiftshader|llvmpipe|software|basic render|warp/i.test(device.renderer),
    `A hardware WebGL renderer is required. Browser reported ${device.renderer || 'no renderer details'}.`);

  const { frames, start, stop } = await canvas.evaluate((element: HTMLCanvasElement) => new Promise<{
    frames: Frame[]; start: number; stop: number;
  }>(resolve => {
    const left = element.getBoundingClientRect().left + element.clientWidth / 3;
    const top = element.getBoundingClientRect().top + element.clientHeight / 2;
    const startAt = performance.now() + 3_000;
    const stopAt = startAt + 30_000;
    const setCapture = element.setPointerCapture;
    const releaseCapture = element.releasePointerCapture;
    // Synthetic input has no active browser pointer to capture.
    element.setPointerCapture = element.releasePointerCapture = () => undefined;
    let dragging = false;
    let x = left;
    const pointer = (type: string, down: boolean) => element.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, isPrimary: true, pointerId: 1, pointerType: 'mouse',
      button: 0, buttons: Number(down), clientX: x, clientY: top,
    }));
    const setDragging = (active: boolean) => {
      if (active === dragging) return;
      if (active) x = left;
      pointer(active ? 'pointerdown' : 'pointerup', active);
      dragging = active;
    };
    function input(now: number) {
      if (now >= stopAt) {
        setDragging(false);
        element.setPointerCapture = setCapture;
        element.releasePointerCapture = releaseCapture;
        resolve({ start: startAt, stop: stopAt, frames: window.brickViewportFrames.filter(frame =>
          frame.now >= startAt && frame.now < stopAt) });
        return;
      }
      const phase = (now - startAt + 4_000) % 4_000;
      setDragging(phase < 2_600);
      if (dragging) {
        x = left + phase * .14;
        pointer('pointermove', true);
      } else {
        element.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: phase < 3_300 ? -1 : 1 }));
      }
      requestAnimationFrame(input);
    }
    requestAnimationFrame(input);
  }));
  const perSecond = Array.from({ length: 30 }, (_, second) => frames.filter(frame =>
    frame.now >= start + second * 1_000 && frame.now < start + (second + 1) * 1_000).length);
  const timings = frames.slice(1).map((frame, index) => frame.now - frames[index].now).sort((a, b) => a - b);
  const metrics = { ...device, averageFps: frames.length * 1000 / (stop - start), perSecond,
    p95FrameMs: timings[Math.ceil(timings.length * .95) - 1], maxDrawCalls: Math.max(...frames.map(frame => frame.calls)) };
  console.info('M3 hardware benchmark', JSON.stringify(metrics));
  await testInfo.attach('Viewport hardware benchmark', { contentType: 'application/json', body: JSON.stringify(metrics, null, 2) });
  expect(Math.min(...perSecond)).toBeGreaterThanOrEqual(30);
  expect(metrics.maxDrawCalls).toBeLessThanOrEqual(20);
});
