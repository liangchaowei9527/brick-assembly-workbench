import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const backendPort = Number(process.env.BRICK_API_PORT ?? 8000);
if (!Number.isInteger(backendPort) || backendPort < 1 || backendPort > 65535) {
  throw new Error('BRICK_API_PORT 需要是有效的端口号。');
}
const proxy = { '/api': `http://127.0.0.1:${backendPort}` };

export default defineConfig({
  plugins: [react()],
  optimizeDeps: { include: ['pdfkit'] },
  server: { host: '127.0.0.1', port: 5173, strictPort: true, proxy },
  preview: { host: '127.0.0.1', port: 4173, strictPort: true, proxy },
  build: {
    rollupOptions: {
      output: { manualChunks(id) { if (id.includes('/node_modules/three/')) return 'three'; } },
    },
    chunkSizeWarningLimit: 600,
  },
});
