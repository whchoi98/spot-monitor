#!/usr/bin/env node
// Checks the deployed Spot Monitor the way a person reaches it: through CloudFront, without a login.
//
//   node scripts/verify-live.mjs
//
// It reads infra/env.local.sh and the edge stack, asks the app as anyone on the internet does
// (the page, the data, the visitor count, the old sign-in path), opens the status screen, the
// finder and the GPU screen in a browser, reads the snapshot of every Region and the model catalog,
// reads the forecast of one GPU type and opens the forecast screen (no explanation is asked for:
// a request without a pass must be refused), and then looks at the ALB, the Pods, their nodes and
// the forecast job. Nobody signs in and no user is created. The browser of a run counts as one visit.
// The CloudFront address and every identifier are masked in everything it prints.
//
// Exit code: 0 when every check passes, 1 when one fails, 2 when the checks could not start.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chatProblems } from './verify-lib.mjs';
import { chatRunOf } from './verify-lib.mjs';
import { accountProblems, assetPaths, cronJobProblems, firstGpuTypeWithSpot, forecastOff, forecastProblems, hasIgwRoute, ingressRuleProblems, injectionProblems, makeMask, modelCatalogProblems, parseEnvFile, placementProblems, presenceProblems, readScoreCells, scoreCellCount, snapshotProblems } from './verify-lib.mjs';

// the names scripts/deploy.sh and scripts/preflight.sh use (scripts/infra.test.mjs compares them)
const EDGE_STACK = 'spot-monitor-edge';
const NAMESPACE = 'spot-monitor';
const ALB_NAME = 'spot-monitor-icn-private';
const API_NAME = 'spot-monitor-api';
const NODEPOOL = 'general';
/** The serving server of the forecasts: a CronJob whose Pod has a GPU node of its own for some minutes of every hour. */
const SERVING = { name: 'spot-monitor-chronos', nodepool: 'spot-monitor-gpu' };
const FORECAST_JOB = 'spot-monitor-forecast';
// the forecast job starts every hour (infra/k8s/cronjobs.yaml)
const FORECAST_PERIOD_SEC = 3600;
const VISITOR_COOKIE = 'sm_visitor';
// the header a page of this app adds to what it sends, and the one that carries the visitor pass (packages/web/src/views/chat/chatClient.ts)
const OWN_HEADER = 'x-spot-monitor';
const PASS_HEADER = 'x-visitor-pass';
// Questions that need one tool each, asked in this order. They go to the model of the deployed app: --no-chat leaves them out.
const CHAT_QUESTIONS = [
  ['ko', '서울에서 Spot 가격이 가장 낮은 GPU 타입 3개'],
  ['ko', '도쿄에서 Spot 가격이 가장 낮은 일반 타입 3개'],
  ['en', 'Three GPU types with the lowest Spot price in us-east-1'],
];
const NO_CHAT = process.argv.includes('--no-chat');

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const stop = (message) => {
  console.error(message);
  process.exit(2);
};

// ---------------------------------------------------------------- what the checks need
const envPath = join(root, 'infra', 'env.local.sh');
if (!existsSync(envPath)) stop('infra/env.local.sh is missing: run scripts/preflight.sh --emit-env first.');
const env = parseEnvFile(readFileSync(envPath, 'utf8'));
const config = JSON.parse(readFileSync(join(root, 'packages', 'shared', 'src', 'config', 'regions.json'), 'utf8'));
const REGION = config.homeRegion;
if (env.AWS_REGION !== REGION) stop(`infra/env.local.sh is not for the home Region ${REGION}: run scripts/preflight.sh --emit-env again.`);
for (const name of ['KUBE_CONTEXT', 'VPC_ID', 'VPC_ORIGIN_SG_ID']) {
  if (!env[name]) stop(`infra/env.local.sh has no ${name}: run scripts/preflight.sh --emit-env again.`);
}

// the limit of a day the manifest gives the API Pods: /api/status has to say the same
const apiManifest = join(root, 'infra', 'k8s', 'api.yaml');
if (!existsSync(apiManifest)) stop('infra/k8s/api.yaml is missing.');
const apiManifestText = readFileSync(apiManifest, 'utf8');
const CHAT_PER_DAY = Number(/\{ name: CHAT_PER_DAY, value: "(\d+)" \}/.exec(apiManifestText)?.[1]);
// The manifest turns the chat off with CHAT_ENABLED "0" (the rollback). Its checks are then left out and one line says so.
const CHAT_OFF = /\{ name: CHAT_ENABLED, value: "0" \}/.test(apiManifestText);
if (!Number.isSafeInteger(CHAT_PER_DAY)) stop('infra/k8s/api.yaml has no CHAT_PER_DAY.');

// the header values the API sets, from the build of the same source that runs in the Pods
const headersPath = join(root, 'packages', 'api', 'dist', 'plugins', 'headers.js');
if (!existsSync(headersPath)) stop('packages/api/dist is missing: run npm run build first.');
const { SECURITY_HEADERS } = await import(pathToFileURL(headersPath).href);
const { chromium } = await import('@playwright/test').catch(() => stop('@playwright/test is not installed: run npm install first.'));

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
// one line, without the colour codes a tool puts into its messages
const flat = (text) => String(text ?? '').replace(/\u001b\[[0-9;]*m/g, '').replace(/\s+/g, ' ').trim();
const hidden = []; // [value, label] pairs that never reach the output
let mask = makeMask(hidden);
function hide(value, label) {
  hidden.push([value, label]);
  mask = makeMask(hidden);
}

// Runs a command and returns the JSON it prints.
function run(command, args, label) {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { env: { ...process.env, AWS_PAGER: '' } });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    child.stderr.on('data', (chunk) => (err += chunk));
    child.on('error', fail);
    child.on('close', (code) => {
      if (code !== 0) return fail(new Error(`${label}: ${flat(err).slice(0, 300)}`));
      try {
        done(out.trim() ? JSON.parse(out) : null);
      } catch {
        fail(new Error(`${label}: the answer is not JSON`));
      }
    });
    child.stdin.end();
  });
}
const aws = (args) => run('aws', [...args, '--region', REGION, '--output', 'json'], `aws ${args[0]} ${args[1]}`);
// the context is named on every call; the current context of the kubeconfig is never used
const kube = (args) => run('kubectl', ['--context', env.KUBE_CONTEXT, ...args, '-o', 'json'], `kubectl ${args.join(' ')}`);

async function stackOutput(stack, key) {
  const found = await aws(['cloudformation', 'describe-stacks', '--stack-name', stack]);
  const value = found?.Stacks?.[0]?.Outputs?.find((output) => output.OutputKey === key)?.OutputValue;
  if (!value) throw new Error(`the stack ${stack} has no output ${key}`);
  return value;
}

let domain = '';
try {
  domain = await stackOutput(EDGE_STACK, 'DistributionDomainName');
} catch (error) {
  stop(`The deployment could not be read: ${mask(flat(error.message))}`);
}
hide(domain, '<address>');
const base = `https://${domain}`;

let fails = 0;
const pass = (line) => console.log(`- [PASS] ${mask(line)}`);
const fail = (line) => {
  fails += 1;
  console.log(`- [FAIL] ${mask(line)}`);
};
// Runs one check. `run` returns the detail of a pass or throws what went wrong.
async function check(name, body) {
  try {
    const detail = await body();
    pass(detail ? `${name}: ${detail}` : name);
    return true;
  } catch (error) {
    const cause = error?.cause?.code ? ` (${error.cause.code})` : '';
    fail(`${name}: ${flat(error?.message).slice(0, 300)}${cause}`);
    return false;
  }
}
const expect = (condition, message) => {
  if (!condition) throw new Error(message);
};

// One request as a browser sends it, without following a redirect and without a cookie.
const ask = (path, init = {}) => fetch(`${base}${path}`, { redirect: 'manual', signal: AbortSignal.timeout(30_000), ...init });
const get = (path) => ask(path);

// The subnets among `subnetIds` that have a route to an internet gateway. A subnet without a
// route table of its own uses the main route table of the VPC.
async function publicSubnets(subnetIds) {
  const open = [];
  let main;
  for (const subnet of new Set(subnetIds)) {
    const own = await aws(['ec2', 'describe-route-tables', '--filters', `Name=association.subnet-id,Values=${subnet}`]);
    let table = own?.RouteTables?.[0];
    if (!table) {
      main ??= (await aws(['ec2', 'describe-route-tables', '--filters', `Name=vpc-id,Values=${env.VPC_ID}`, 'Name=association.main,Values=true']))?.RouteTables?.[0];
      table = main;
    }
    if (hasIgwRoute(table)) open.push(subnet);
  }
  return open;
}

console.log('Checking the deployed app (the address and every identifier are masked).');

// ---------------------------------------------------------------- as anyone on the internet
await check('the sign-in path leads to the status screen', async () => {
  const response = await get('/auth/login');
  const to = response.headers.get('location') ?? 'missing';
  expect(response.status >= 300 && response.status < 400, `status ${response.status}, not a redirect`);
  // the address of a sign-in page is never printed: only whether the way leads back to this site
  expect(to === '/' || to === `${base}/`, 'the redirect does not lead to /');
  return `status ${response.status} to /`;
});

await check('the collection status names no account', async () => {
  const response = await get('/api/status');
  const text = await response.text();
  expect(response.status === 200, `status ${response.status}`);
  expect(response.headers.get('set-cookie') === null, 'the answer sets a cookie');
  const problems = accountProblems(text);
  expect(problems.length === 0, problems.join('; '));
  return 'status 200, no account ID, no cookie';
});

if (CHAT_OFF) console.log('- [SKIP] the checks of the chat: infra/k8s/api.yaml sets CHAT_ENABLED to "0"');
if (!CHAT_OFF) await check('the collection status says the chat is on, with the limit of a day', async () => {
  const response = await get('/api/status');
  expect(response.status === 200, `status ${response.status}`);
  const { chat } = await response.json();
  expect(chat !== null && typeof chat === 'object', 'the status has no chat');
  expect(chat.enabled === true, 'the chat is off');
  expect(chat.limit === CHAT_PER_DAY, `the limit of a day is ${chat.limit}, the manifest sets ${CHAT_PER_DAY}`);
  return `on, ${chat.questions} of ${chat.limit} questions today, ${chat.calls} model calls`;
});

// One question to the chat: the time to its first event and to the first text of the answer that stays, and the names of its events.
async function chatRun(lang, question, headers) {
  const started = performance.now();
  const response = await ask('/api/chat', {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify({ lang, turns: [{ role: 'user', text: question }] }),
    signal: AbortSignal.timeout(60_000),
  });
  expect(response.status === 200, `status ${response.status}`);
  expect((response.headers.get('content-type') ?? '').startsWith('text/event-stream'), 'the answer is not an event stream');
  const seen = [];
  const decoder = new TextDecoder();
  let pending = '';
  for await (const chunk of response.body) {
    pending += decoder.decode(chunk, { stream: true });
    for (let end = pending.indexOf('\n\n'); end >= 0; end = pending.indexOf('\n\n')) {
      const block = pending.slice(0, end);
      pending = pending.slice(end + 2);
      const name = /^event: (\w+)$/m.exec(block)?.[1];
      if (!name) continue; // a comment line that keeps the connection open
      // the phase of a status: `tool` says that the words before it were not the answer
      const phase = name === 'status' ? /^data: .*"phase":"(\w+)"/m.exec(block)?.[1] : undefined;
      seen.push({ name, phase, ms: performance.now() - started });
    }
  }
  return chatRunOf(seen);
}

if (CHAT_OFF) {
  // said above, once for the three checks of the chat
} else if (NO_CHAT) {
  console.log('- [SKIP] the chat answers three questions within its targets: --no-chat, no question was sent to the model');
} else {
  await check('the chat answers three questions within its targets', async () => {
    // as a browser does it: the visitor cookie, then a pass for it, then the questions with the pass
    const first = await get('/api/presence');
    expect(first.status === 200, `the visitor count answers ${first.status}`);
    const cookie = ((first.headers.getSetCookie?.() ?? []).find((line) => line.startsWith(`${VISITOR_COOKIE}=`)) ?? '').split(';')[0];
    expect(cookie !== '', `no ${VISITOR_COOKIE} cookie`);
    const passed = await ask('/api/presence/pass', { method: 'POST', headers: { cookie, [OWN_HEADER]: '1' } });
    expect(passed.status === 200, `the visitor pass answers ${passed.status}`);
    const { pass: visitorPass } = await passed.json();
    expect(typeof visitorPass === 'string' && visitorPass !== '', 'no visitor pass');
    const runs = [];
    for (const [lang, question] of CHAT_QUESTIONS) runs.push(await chatRun(lang, question, { cookie, [OWN_HEADER]: '1', [PASS_HEADER]: visitorPass }));
    const problems = chatProblems(runs);
    expect(problems.length === 0, problems.join('; '));
    const ms = (values) => values.map((value) => Math.round(value)).join(', ');
    return `first event after ${ms(runs.map((run) => run.firstEventMs))} ms, first text after ${ms(runs.map((run) => run.firstTextMs))} ms, every answer ended with done and named a screen`;
  });
}

await check('the visitor count answers with numbers, hands out its cookie and refuses a signal of another site', async () => {
  const response = await get('/api/presence');
  const body = await response.json().catch(() => null);
  expect(response.status === 200, `status ${response.status}`);
  expect(response.headers.get('cache-control') === 'no-store', `cache-control is ${response.headers.get('cache-control') ?? 'missing'}`);
  const problems = presenceProblems(body);
  expect(problems.length === 0, problems.join('; '));
  const cookie = (response.headers.getSetCookie?.() ?? []).find((line) => line.startsWith(`${VISITOR_COOKIE}=`)) ?? '';
  expect(cookie !== '', `no ${VISITOR_COOKIE} cookie`);
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax']) expect(cookie.includes(flag), `the cookie is not ${flag}`);
  // a form of another site can send the cookie but not the header of this app
  const forged = await ask('/api/presence', { method: 'POST', headers: { cookie: cookie.split(';')[0] } });
  await forged.arrayBuffer();
  expect(forged.status === 403, `a signal without the header of the app answers ${forged.status}, not 403`);
  return `${body.active} active, ${body.total} visits, the cookie is HttpOnly and Secure, a foreign signal answers 403`;
});

await check('/healthz answers', async () => {
  const response = await get('/healthz');
  const body = await response.json().catch(() => null);
  expect(response.status === 200, `status ${response.status}`);
  expect(body?.ok === true, 'the answer is not {"ok":true}');
  return 'status 200';
});

let assets = [];
await check('the page carries the security headers of the API', async () => {
  const response = await get('/');
  const html = await response.text();
  expect(response.status === 200, `status ${response.status}`);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    expect(response.headers.get(name) === value, `${name} is ${response.headers.get(name) ?? 'missing'}`);
  }
  assets = assetPaths(html);
  return Object.keys(SECURITY_HEADERS).join(', ');
});

for (const [path, type] of [
  ['/manifest.webmanifest', 'application/manifest+json'],
  ['/sw.js', 'javascript'],
]) {
  await check(`${path} is served`, async () => {
    const response = await get(path);
    await response.arrayBuffer();
    const got = response.headers.get('content-type') ?? 'missing';
    expect(response.status === 200, `status ${response.status}`);
    expect(got.includes(type), `content-type is ${got}`);
    return `status 200, ${got}`;
  });
}

await check('a second request for an asset is answered from the CloudFront cache', async () => {
  expect(assets.length > 0, 'the page names no /assets/ file');
  let seen = 'missing';
  for (let request = 1; request <= 5; request += 1) {
    const response = await get(assets[0]);
    await response.arrayBuffer();
    expect(response.status === 200, `status ${response.status}`);
    seen = response.headers.get('x-cache') ?? 'missing';
    if (request > 1 && seen === 'Hit from cloudfront') return `x-cache: ${seen} on request ${request}`;
    await sleep(500);
  }
  throw new Error(`x-cache is "${seen}" after 5 requests`);
});

// ---------------------------------------------------------------- in a browser
let page = null;
const browserProblems = [];
const note = (text) => browserProblems.push(flat(text).slice(0, 200));
let pods = [];

const browser = await chromium.launch();
try {
  await check('the status table shows rows without a sign-in', async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    page = await context.newPage();
    page.on('pageerror', (error) => note(`pageerror ${error.message}`));
    page.on('console', (message) => {
      if (message.type() === 'error') note(message.text());
    });
    await page.goto(`${base}/`);
    await page.locator('tr[data-type]').first().waitFor({ timeout: 30_000 });
    expect(new URL(page.url()).hostname === domain, 'the page left the site');
    expect((await page.locator('a[href^="/auth/"]').count()) === 0, 'the page links to a sign-in or a sign-out');
    const rows = await page.locator('tr[data-type]').count();
    await sleep(1_000); // errors that arrive just after the first rows
    expect(browserProblems.length === 0, `${browserProblems.length} browser error(s), the first: ${browserProblems[0]}`);
    return `${rows} rows on the screen, no browser error`;
  });

  await check('the finder lists candidates', async () => {
    expect(page !== null, 'the page did not open');
    await page.goto(`${base}/find`);
    await page.locator('tr[data-candidate]').first().waitFor({ timeout: 30_000 });
    const rows = await page.locator('tr[data-candidate]').count();
    // a collected score is a number; a score that is not collected is said in words
    const scored = await page.locator('tr[data-candidate] td[data-col="score"]').evaluateAll((cells) => cells.filter((cell) => /\d/.test(cell.textContent ?? '')).length);
    await sleep(1_000);
    expect(browserProblems.length === 0, `${browserProblems.length} browser error(s), the first: ${browserProblems[0]}`);
    return `${rows} candidates on the screen, ${scored} with a collected score, no browser error`;
  });

  await check('the GPU screen gives a verdict for GPU types', async () => {
    expect(page !== null, 'the page did not open');
    await page.goto(`${base}/gpu`);
    await page.locator('tr[data-type][data-fit]').first().waitFor({ timeout: 30_000 });
    const rows = await page.locator('tr[data-type][data-fit]').count();
    const judged = await page.locator('tr[data-type][data-fit]:not([data-fit="unknown"])').count();
    const need = flat(await page.locator('[data-need] strong').textContent({ timeout: 5_000 }).catch(() => ''));
    await sleep(1_000);
    expect(judged >= 1, `none of the ${rows} GPU types has a verdict`);
    expect(need !== '', 'the screen names no memory need');
    expect(browserProblems.length === 0, `${browserProblems.length} browser error(s), the first: ${browserProblems[0]}`);
    return `${rows} GPU types on the screen, ${judged} with a verdict, the first model needs ${need}, no browser error`;
  });

  await check('the GPU view of all regions charts placement scores by GPU model', async () => {
    expect(page !== null, 'the page did not open');
    await page.goto(`${base}/?region=all&mode=gpu`);
    await page.locator('[data-panel="scores"]').waitFor({ timeout: 30_000 });
    // the chart lists every cell that has a value in a table for screen readers; the panel is on the page before its cells are
    const { cells, panel } = await readScoreCells(page);
    const scored = scoreCellCount(cells);
    await sleep(1_000);
    expect(scored >= 1, `no cell of the chart holds a score (${cells.length} cells listed; the panel says: ${panel || 'nothing'})`);
    expect(browserProblems.length === 0, `${browserProblems.length} browser error(s), the first: ${browserProblems[0]}`);
    return `${scored} cells with a score, no browser error`;
  });

  await check('the model catalog answers with models collected in the last two days', async () => {
    const response = await get('/api/catalog/models');
    expect(response.status === 200, `status ${response.status}`);
    expect(response.headers.get('set-cookie') === null, 'the answer sets a cookie');
    const catalog = await response.json().catch(() => null);
    const age = response.headers.get('x-data-age');
    const problems = modelCatalogProblems(catalog, age);
    expect(problems.length === 0, problems.join('; '));
    const left = Array.isArray(catalog.skipped) ? catalog.skipped.length : 0;
    return `${catalog.models.length} models, ${Math.floor(Number(age) / 3600)} h old, ${left} repositories left out, no cookie`;
  });

  if (!CHAT_OFF) await check('the chat panel opens from its button', async () => {
    expect(page !== null, 'the page did not open');
    expect(new URL(page.url()).hostname === domain, 'the page is not on the site');
    await page.locator('[data-chat-open]').click({ timeout: 10_000 });
    const panel = page.locator('[data-chat-panel]');
    await panel.waitFor({ timeout: 10_000 });
    const examples = await panel.locator('[data-chat-example]').count();
    expect(examples === 4, `${examples} example questions (want 4)`);
    expect(!(await panel.locator('textarea[name="chat"]').isDisabled()), 'the input is off');
    await panel.locator('[data-chat-close]').click();
    // no question is sent here: the questions above are the ones that reach the model
    return 'open, with 4 example questions and an input that takes a question';
  });

  await check('the page counts this browser as a visitor', async () => {
    expect(page !== null, 'the page did not open');
    expect(new URL(page.url()).hostname === domain, 'the page is not on the site');
    const count = page.locator('footer[data-statusbar] details[data-visitors="ok"]');
    await count.waitFor({ timeout: 30_000 });
    const number = async (selector) => Number((await count.locator(selector).textContent())?.replace(/\D/g, ''));
    // the page signals right after its first read
    let active = 0;
    for (let look = 0; look < 20 && active < 1; look += 1) {
      active = await number('[data-active]');
      if (active < 1) await sleep(500);
    }
    const total = await number('[data-total]');
    expect(active >= 1, `${active} active browsers while this one is open`);
    expect(total >= 1, `${total} visits in all while this one is open`);
    return `${active} active, ${total} visits`;
  });

  for (const { code } of config.regions) {
    await check(`the snapshot of ${code} answers without a login`, async () => {
      const response = await get(`/api/snapshot/${code}`);
      expect(response.status === 200, `status ${response.status}`);
      expect(response.headers.get('set-cookie') === null, 'the answer sets a cookie');
      const snapshot = await response.json().catch(() => null);
      const now = Math.floor(Date.now() / 1000);
      const problems = snapshotProblems(snapshot, { region: code, now, encoding: response.headers.get('content-encoding') });
      expect(problems.length === 0, problems.join('; '));
      return `${snapshot.types.length} types, prices ${Math.floor((now - snapshot.pricesAt) / 60)} min old, gzip, no cookie`;
    });
  }

  // -------------------------------------------------------------- the forecasts
  // scripts/deploy.sh forecast --off suspends the forecast job and the server it calls: the
  // stored forecast then grows old on purpose, so the checks that want a fresh forecast and a last
  // run are left out. A cluster that does not answer is not taken for "off": the checks run.
  let forecastJob = null;
  let servingJob = null;
  let forecastIsOff = false;
  try {
    forecastJob = await kube(['-n', NAMESPACE, 'get', 'cronjob', FORECAST_JOB]);
    servingJob = await kube(['-n', NAMESPACE, 'get', 'cronjob', SERVING.name]);
    forecastIsOff = forecastOff(forecastJob, servingJob);
  } catch {
    // the checks of the Pods and of the job name what could not be read
  }
  if (forecastIsOff) console.log('- [SKIP] the checks of the forecast serving and job: the forecast is switched off (the CronJobs of the forecast job and of its server are suspended; scripts/deploy.sh forecast starts both)');

  let forecastType = null;
  if (!forecastIsOff) await check('the forecast of the first GPU type of the home Region has two horizons for every AZ', async () => {
    const [snapshot, catalog] = await Promise.all([get(`/api/snapshot/${REGION}`).then((r) => r.json()), get('/api/catalog/instances').then((r) => r.json())]);
    // a GPU type without a Spot price has no price forecast: the check takes one that has a price
    const type = firstGpuTypeWithSpot(snapshot, catalog);
    expect(type !== null, 'the snapshot of the home Region has no GPU type with a Spot price');
    const response = await get(`/api/forecast?${new URLSearchParams({ type, region: REGION })}`);
    expect(response.status === 200, `status ${response.status}`);
    expect(response.headers.get('set-cookie') === null, 'the answer sets a cookie');
    const body = await response.json().catch(() => null);
    const now = Math.floor(Date.now() / 1000);
    const problems = forecastProblems(body, { now });
    expect(problems.length === 0, problems.slice(0, 4).join('; '));
    forecastType = type;
    const { forecast } = body;
    const score = forecast.score ? 'a score forecast' : `no score forecast (${forecast.scoreMissing})`;
    return `${type}: ${forecast.price.azs.length} AZs, ${Math.floor((now - forecast.generatedAt) / 60)} min old, ${score}, model ${forecast.model}`;
  });

  await check('an explanation is refused without a visitor pass, and from another site', async () => {
    // neither request reaches the model: the first carries no pass, the second not the header of the app's own pages
    const body = JSON.stringify({ type: forecastType ?? 'g6e.xlarge', region: REGION });
    const own = await ask('/api/forecast/explain', { method: 'POST', headers: { 'content-type': 'application/json', 'x-spot-monitor': '1' }, body });
    expect(own.status === 401, `status ${own.status} without a pass (want 401)`);
    const other = await ask('/api/forecast/explain', { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    expect(other.status === 403, `status ${other.status} without the header of the app (want 403)`);
    return '401 without a pass, 403 without the header of the app';
  });

  if (!forecastIsOff) await check('the forecast screen shows the estimates of both horizons', async () => {
    expect(page !== null, 'the page did not open');
    expect(forecastType !== null, 'no type with a forecast was found');
    await page.goto(`${base}/forecast?${new URLSearchParams({ region: REGION, type: forecastType })}`);
    const price = page.locator(`[data-card="${forecastType}"] [data-price]`);
    const mid = (horizon) => price.locator(`[data-horizon="${horizon}"] [data-mid]`);
    await mid('24h').waitFor({ timeout: 30_000 });
    const [day, week] = [flat(await mid('24h').textContent()), flat(await mid('7d').textContent())];
    expect(day !== '' && day !== '-' && week !== '' && week !== '-', `the estimates read "${day}" and "${week}"`);
    return `${forecastType}: ${day} in 24 hours, ${week} in 7 days (estimates)`;
  });

  await check('the architecture screen draws the system with its last collection, and the model with a stored forecast', async () => {
    expect(page !== null, 'the page did not open');
    await page.goto(`${base}/architecture`);
    const nodes = page.locator('[data-panel="flow"] [data-node]');
    await nodes.first().waitFor({ timeout: 30_000 });
    await page.locator('[data-live-at="prices"] time').waitFor({ timeout: 30_000 });
    // with the forecast switched off the stored one stays: a figure without one says so on the screen
    const figure = page.locator(forecastIsOff ? '[data-figure]' : '[data-figure][data-real="yes"]');
    await figure.waitFor({ timeout: 30_000 });
    const [drawn, groups] = [await nodes.count(), await page.locator('[data-panel="accuracy"] [data-group]').count()];
    const collected = flat(await page.locator('[data-live-at="prices"] time').textContent());
    expect(drawn >= 1, 'the map has no component');
    expect(browserProblems.length === 0, `${browserProblems.length} browser error(s), the first: ${browserProblems[0]}`);
    return `${drawn} components, prices ${collected}, a ${(await figure.getAttribute('data-real')) === 'yes' ? 'stored' : 'made-up'} forecast, ${groups} groups of errors, no browser error`;
  });

  // -------------------------------------------------------------- the ALB, the Pods, the nodes
  await check('the ALB is internal and lets in only the CloudFront VPC origins on port 80', async () => {
    const alb = (await aws(['elbv2', 'describe-load-balancers', '--names', ALB_NAME]))?.LoadBalancers?.[0];
    expect(alb, `the ALB ${ALB_NAME} was not found`);
    hide(alb.DNSName, '<alb>');
    expect(alb.Scheme === 'internal', `the scheme is ${alb.Scheme}`);
    const groups = alb.SecurityGroups ?? [];
    expect(groups.length > 0, 'the ALB has no security group');
    const rules = (await aws(['ec2', 'describe-security-group-rules', '--filters', `Name=group-id,Values=${groups.join(',')}`]))?.SecurityGroupRules ?? [];
    const problems = ingressRuleProblems(rules, env.VPC_ORIGIN_SG_ID);
    expect(problems.length === 0, problems.join('; '));
    const subnets = (alb.AvailabilityZones ?? []).map((zone) => zone.SubnetId);
    expect(subnets.length >= 2, `the ALB is in ${subnets.length} subnet(s)`);
    const open = await publicSubnets(subnets);
    expect(open.length === 0, `${open.length} of its ${subnets.length} subnets have a route to an internet gateway`);
    return `internal, 1 inbound rule over ${groups.length} security group(s): tcp 80 from the VPC origin group; ${subnets.length} private subnets`;
  });

  await check(`every Pod is on a ${NODEPOOL} node, a serving Pod on a ${SERVING.nodepool} node, all in private subnets, the API Pods in two zones`, async () => {
    pods = (await kube(['-n', NAMESPACE, 'get', 'pods']))?.items ?? [];
    expect(pods.length > 0, `the namespace ${NAMESPACE} has no Pod`);
    const nodes = (await kube(['get', 'nodes']))?.items ?? [];
    const placed = placementProblems(pods, nodes, { nodepool: NODEPOOL, apiName: API_NAME, serving: { ...SERVING, now: Math.floor(Date.now() / 1000) } });
    expect(placed.problems.length === 0, placed.problems.slice(0, 4).join('; '));
    expect(placed.nodeNames.length > 0, 'no Pod is on a node');
    const instances = placed.nodeNames.map((name) => nodes.find((node) => node.metadata.name === name)?.spec?.providerID?.split('/').pop() ?? '');
    expect(instances.every((id) => id.startsWith('i-')), 'a node has no EC2 instance ID');
    const found = await aws(['ec2', 'describe-instances', '--instance-ids', ...instances]);
    const subnets = (found?.Reservations ?? []).flatMap((reservation) => reservation.Instances ?? []).map((instance) => instance.SubnetId);
    expect(subnets.length === instances.length, `${subnets.length} of ${instances.length} node instances were found`);
    const open = await publicSubnets(subnets);
    expect(open.length === 0, `${open.length} node subnet(s) have a route to an internet gateway`);
    const gone = placed.goneNodes ? `; ${placed.goneNodes} finished Pod(s) whose node is gone` : '';
    return `${pods.length} Pods on ${placed.nodeNames.length} node(s) in ${new Set(subnets).size} private subnet(s); API Pods in ${placed.apiZones.join(' and ')}; ${placed.servingReady} serving Pod ready${gone}`;
  });

  const lastRun = async (stored, name) => {
    const cronjob = stored ?? (await kube(['-n', NAMESPACE, 'get', 'cronjob', name]));
    const now = Math.floor(Date.now() / 1000);
    const problems = cronJobProblems(cronjob, { now, periodSec: FORECAST_PERIOD_SEC });
    expect(problems.length === 0, problems.join('; '));
    return `${Math.floor((now - Date.parse(cronjob.status.lastSuccessfulTime) / 1000) / 60)} min ago`;
  };
  if (!forecastIsOff) {
    await check('the last run of the forecast job succeeded', () => lastRun(forecastJob, FORECAST_JOB));
    await check('the last run of the serving server ended well', () => lastRun(servingJob, SERVING.name));
  }

  await check('no Pod carries injected instrumentation', async () => {
    expect(pods.length > 0, 'the Pods could not be read');
    const problems = injectionProblems(pods);
    expect(problems.length === 0, problems.slice(0, 4).join('; '));
    return `${pods.length} Pods with one container each and no init container`;
  });
} finally {
  await browser.close();
}

if (browserProblems.length) {
  console.log('');
  console.log(`Browser errors seen (${browserProblems.length}):`);
  for (const problem of [...new Set(browserProblems)].slice(0, 10)) console.log(`- ${mask(problem)}`);
}
console.log('');
console.log(fails === 0 ? 'Result: all checks passed.' : `Result: ${fails} check(s) failed.`);
process.exit(fails === 0 ? 0 : 1);
