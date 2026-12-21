import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const src = (pkg: string) => fileURLToPath(new URL(`./packages/${pkg}/src/index.ts`, import.meta.url));

// Tests import the workspace packages from source, so no build is needed before `npm test`.
export default defineConfig({
  resolve: {
    alias: {
      '@spot-monitor/shared': src('shared'),
      '@spot-monitor/store': src('store'),
      '@spot-monitor/collector': src('collector'),
      '@spot-monitor/forecast': src('forecast'),
      // the module vite-plugin-pwa makes at build time; tests get a stand-in that registers nothing
      'virtual:pwa-register': fileURLToPath(new URL('./packages/web/src/testing/pwaRegister.ts', import.meta.url)),
    },
  },
  test: {
    passWithNoTests: true,
    projects: [
      { extends: true, test: { name: 'shared', environment: 'node', include: ['packages/shared/src/**/*.test.ts'] } },
      { extends: true, test: { name: 'store', environment: 'node', include: ['packages/store/src/**/*.test.ts'] } },
      { extends: true, test: { name: 'collector', environment: 'node', include: ['packages/collector/src/**/*.test.ts'] } },
      { extends: true, test: { name: 'forecast', environment: 'node', include: ['packages/forecast/src/**/*.test.ts'] } },
      { extends: true, test: { name: 'api', environment: 'node', include: ['packages/api/src/**/*.test.ts'] } },
      { extends: true, test: { name: 'scripts', environment: 'node', include: ['scripts/**/*.test.mjs'] } },
      {
        extends: true,
        plugins: [react()],
        test: {
          name: 'web',
          environment: 'happy-dom',
          include: ['packages/web/src/**/*.test.{ts,tsx}'],
          // CSS is processed so tokens.test.ts can read tokens.css; CSS Modules keep their class names
          css: { include: /.+/, modules: { classNameStrategy: 'non-scoped' } },
        },
      },
    ],
  },
});
