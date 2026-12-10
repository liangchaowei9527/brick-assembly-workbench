import { build } from 'vite';

await build({
  configFile: false,
  publicDir: false,
  build: { ssr: 'scripts/project-sync.ts', outDir: 'dist-sync', emptyOutDir: true },
});
