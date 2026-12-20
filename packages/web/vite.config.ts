import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { manifest, navigateFallbackDenylist, precacheGlobs, runtimeCaching } from './src/pwa/swConfig.js';

const api = process.env.API_ORIGIN ?? 'http://localhost:8080';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      // a new version waits until the reader reloads (src/pwa/UpdatePrompt.tsx)
      registerType: 'prompt',
      // registered from src/pwa/register.ts; the CSP allows no inline script
      injectRegister: false,
      manifest,
      // the icons are public files and the precache patterns below already take them
      includeManifestIcons: false,
      workbox: {
        globPatterns: precacheGlobs,
        navigateFallback: 'index.html',
        navigateFallbackDenylist,
        runtimeCaching,
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  resolve: {
    // the shared package is bundled from source, so the web build does not depend on its dist folder
    alias: { '@spot-monitor/shared': fileURLToPath(new URL('../shared/src/index.ts', import.meta.url)) },
  },
  build: {
    target: 'es2023',
    outDir: 'dist',
    emptyOutDir: true,
  },
  server: {
    // `npm run dev -w @spot-monitor/web` next to a local API server (DATA_DIR=... DEV_AUTH=1)
    proxy: { '/api': api, '/auth': api, '/healthz': api },
  },
});
