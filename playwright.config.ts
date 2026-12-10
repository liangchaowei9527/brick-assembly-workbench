import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/browser',
  forbidOnly: Boolean(process.env.CI),
  workers: 1,
  use: {
    baseURL: 'http://127.0.0.1:5173',
    channel: process.env.BRICK_BROWSER_CHANNEL || undefined,
    reducedMotion: 'reduce',
    launchOptions: { args: process.env.BRICK_HARDWARE_BENCHMARK === '1'
      ? [] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] },
  },
  webServer: {
    command: 'npm run dev',
    url: 'http://127.0.0.1:5173',
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
});
