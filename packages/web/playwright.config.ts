import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';

// Screen tests against the built app: `npm run e2e` at the repository root builds first.
// The server gets fresh local data each run (scripts/make-dev-data.mjs), so "collected 1 minute
// ago" is true while the tests run. It runs as the deployed site does: open to everyone (ACCESS=public).
const root = fileURLToPath(new URL('../..', import.meta.url));
const port = Number(process.env['E2E_PORT'] ?? 18180);

export default defineConfig({
  testDir: './e2e',
  outputDir: '../../test-results',
  fullyParallel: true,
  forbidOnly: process.env['CI'] !== undefined,
  retries: 0,
  reporter: [['list']],
  timeout: 30_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: `http://localhost:${port}`,
    browserName: 'chromium',
    viewport: { width: 1440, height: 900 },
    locale: 'ko-KR',
    timezoneId: 'Asia/Seoul',
    colorScheme: 'light',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node scripts/make-dev-data.mjs && node packages/api/dist/server.js',
    cwd: root,
    // every test asks from this one address at once: the limit of one address is set out of their way
    // the chat answers with its scripted model: no test asks Bedrock
    env: { PORT: String(port), DATA_DIR: 'fixtures/dev-data', ACCESS: 'public', RATE_LIMIT_PER_MINUTE: '100000', CHAT_FAKE_MODEL: '1' },
    url: `http://localhost:${port}/healthz`,
    reuseExistingServer: false,
    stdout: 'ignore',
    stderr: 'pipe',
    timeout: 60_000,
  },
});
