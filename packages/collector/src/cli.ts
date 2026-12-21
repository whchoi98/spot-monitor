#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { liveDeps, localDeps } from './deps.js';
import type { Deps } from './deps.js';
import { runAdvisor } from './jobs/advisor.js';
import { runBackfill } from './jobs/backfill.js';
import { runCatalog } from './jobs/catalog.js';
import { runModels } from './jobs/models.js';
import { runPrices } from './jobs/prices.js';
import { runScores } from './jobs/scores.js';
import { runOnce, runPerRegion } from './runJob.js';
import type { JobName } from './runJob.js';
import { scoreOptsFromEnv } from './scoreConfigs.js';

const JOBS: Record<string, (deps: Deps, env: NodeJS.ProcessEnv) => Promise<{ failed: string[] }>> = {
  catalog: (deps) => runCatalog(deps),
  prices: (deps) => runPerRegion(deps, 'prices', (region) => runPrices(deps, region)),
  backfill: (deps) => runPerRegion(deps, 'backfill', (region) => runBackfill(deps, region)),
  advisor: (deps) => runOnce(deps, 'advisor', () => runAdvisor(deps)),
  scores: (deps, env) => runOnce(deps, 'scores', () => runScores(deps, scoreOptsFromEnv(env))),
  models: (deps) => runOnce(deps, 'models', () => runModels(deps)),
};

export const USAGE = 'usage: cli <catalog|prices|backfill|advisor|scores|models> [--data-dir <dir>]';

/** Runs one collection job. Returns the process exit code: 1 when any region failed. */
export async function main(argv: string[], env: NodeJS.ProcessEnv): Promise<number> {
  const job = argv[0] as JobName | undefined;
  const dirFlag = argv.indexOf('--data-dir');
  const dataDir = dirFlag >= 0 ? argv[dirFlag + 1] : undefined;
  const run = job ? JOBS[job] : undefined;
  if (!run || (dirFlag >= 0 && !dataDir)) {
    console.error(USAGE);
    return 2;
  }
  const local = dataDir ? localDeps(dataDir) : null;
  const deps = local ?? liveDeps(env);
  try {
    const { failed } = await run(deps, env);
    if (failed.length > 0) deps.log({ job, failed });
    return failed.length > 0 ? 1 : 0;
  } finally {
    local?.flush();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2), process.env).then(
    (code) => process.exit(code),
    (err) => {
      console.error(err);
      process.exit(1);
    },
  );
}
