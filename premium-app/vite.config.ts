import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // My Office's own browser modules (web/tasks.js: the task panel)
  resolve: { alias: { '@office-web': decodeURIComponent(new URL('../web', import.meta.url).pathname) } },
  // designs/demo/prop-sizes.json lives outside premium-app/, so the dev server may read the repo root
  server: { port: 5173, host: '127.0.0.1', fs: { allow: ['..'] } },
  // My Office server (server/server.mjs) serves the build at / and the converted Synty models at /models/.
  // Source: GENERAL009/Agent-Office premium-app (MIT, see LICENSE.agent-office), adapted for My Office.
  base: '/',
  build: { outDir: '../web-premium', emptyOutDir: true, chunkSizeWarningLimit: 2000 },
});
