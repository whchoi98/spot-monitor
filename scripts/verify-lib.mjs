// The judgements of scripts/verify-live.mjs, kept apart from the calls that fetch what they judge so
// that they can be tested without a deployed app. Each takes what the app, the AWS CLI or kubectl
// answered and returns the problems it finds; no problem means the check passes.

export const NODEPOOL_LABEL = 'karpenter.sh/nodepool';
export const ZONE_LABEL = 'topology.kubernetes.io/zone';
export const APP_LABEL = 'app.kubernetes.io/name';
/** A forecast older than this is shown as old: the forecast job runs once an hour. */
export const MAX_FORECAST_AGE_SEC = 3 * 3600;
export const MAX_PRICE_AGE_SEC = 30 * 60;
export const MIN_TYPES = 500;
// the models job runs once a day: two days leave room for one failed run
export const MAX_MODELS_AGE_SEC = 2 * 86400;

/** The `export NAME="value"` lines of infra/env.local.sh; a comment may follow the value. */
export function parseEnvFile(text) {
  const values = {};
  for (const line of text.split('\n')) {
    const found = /^export ([A-Z][A-Z0-9_]*)="([^"]*)"\s*(?:#.*)?$/.exec(line.trim());
    if (found) values[found[1]] = found[2];
  }
  return values;
}

const IDENTIFIER_FORMS = [
  [/arn:aws[a-z-]*:[^\s"',)]+/g, '<arn>'],
  [/\bsg-[0-9a-f]{8,17}\b/g, '<sg>'],
  [/\bsubnet-[0-9a-f]{8,17}\b/g, '<subnet>'],
  [/\bvpc-[0-9a-f]{8,17}\b/g, '<vpc>'],
  [/\bi-[0-9a-f]{8,17}\b/g, '<instance>'],
  [/\b[a-z0-9]{13,14}\.cloudfront\.net\b/g, '<cloudfront>'],
  [/\b[a-z0-9-]+\.auth\.[a-z0-9-]+\.amazoncognito\.com\b/g, '<cognito>'],
  [/\b[a-z]{2}-[a-z]+-\d_[A-Za-z0-9]+\b/g, '<pool>'],
  [/\b\d{12}\b/g, '<account>'],
];

/**
 * A function for everything the script prints: the given values first (longest first, so that a
 * value inside another one is not cut in two), then anything with the form of an identifier.
 */
export function makeMask(hidden) {
  const pairs = hidden.filter(([value]) => typeof value === 'string' && value !== '').sort((a, b) => b[0].length - a[0].length);
  return (text) => {
    let out = String(text);
    for (const [value, label] of pairs) out = out.split(value).join(label);
    for (const [form, label] of IDENTIFIER_FORMS) out = out.replace(form, label);
    return out;
  };
}

/** One Region's snapshot as the signed-in page gets it. */
export function snapshotProblems(snapshot, { region, now, encoding }) {
  if (snapshot === null || typeof snapshot !== 'object' || !Array.isArray(snapshot.types)) return ['the answer is not a snapshot'];
  const problems = [];
  if (snapshot.region !== region) problems.push(`the snapshot is for ${snapshot.region}`);
  if (typeof snapshot.pricesAt !== 'number') problems.push('prices were never collected');
  else if (now - snapshot.pricesAt > MAX_PRICE_AGE_SEC) problems.push(`prices are ${Math.floor((now - snapshot.pricesAt) / 60)} min old (limit ${MAX_PRICE_AGE_SEC / 60})`);
  if (snapshot.types.length < MIN_TYPES) problems.push(`${snapshot.types.length} types (need ${MIN_TYPES} or more)`);
  if (encoding !== 'gzip') problems.push(`content-encoding is ${encoding ?? 'missing'}, not gzip`);
  return problems;
}

/**
 * The model catalog as anyone gets it. `age` is the X-Data-Age header of the answer: the seconds
 * since the catalog was built, or null when the answer has none.
 */
export function modelCatalogProblems(catalog, age) {
  if (catalog === null || typeof catalog !== 'object' || !Array.isArray(catalog.models)) return ['the answer is not a model catalog'];
  const problems = [];
  if (catalog.models.length < 1) problems.push('0 models (need 1 or more)');
  const seconds = typeof age === 'string' && /^\d+$/.test(age) ? Number(age) : null;
  if (seconds === null) problems.push('x-data-age is missing');
  else if (seconds >= MAX_MODELS_AGE_SEC) problems.push(`the catalog is ${Math.floor(seconds / 3600)} h old (limit ${MAX_MODELS_AGE_SEC / 3600})`);
  return problems;
}

/**
 * The rules of the ALB's security groups (`describe-security-group-rules`): the only way in is
 * port 80 from the security group of the CloudFront VPC origins.
 */
export function ingressRuleProblems(rules, originGroupId) {
  const inbound = rules.filter((rule) => rule.IsEgress !== true);
  if (inbound.length !== 1) return [`${inbound.length} inbound rules (want 1)`];
  const [rule] = inbound;
  const problems = [];
  if (rule.IpProtocol !== 'tcp' || rule.FromPort !== 80 || rule.ToPort !== 80) problems.push(`the inbound rule is ${rule.IpProtocol} ${rule.FromPort}-${rule.ToPort}, not tcp 80`);
  if (rule.ReferencedGroupInfo?.GroupId !== originGroupId) problems.push('the inbound rule is not from the VPC origin group');
  return problems;
}

/** A subnet is public when its route table has any route to an internet gateway. A table that could not be read counts as public. */
export function hasIgwRoute(routeTable) {
  if (!routeTable || !Array.isArray(routeTable.Routes)) return true;
  return routeTable.Routes.some((route) => typeof route.GatewayId === 'string' && route.GatewayId.startsWith('igw-'));
}

const FINISHED = new Set(['Succeeded', 'Failed']);

/** expireAfter of infra/k8s/gpu-nodepool.yaml, and how much later the node may still be there while it is taken away. */
const SERVING_NODE_MIN = 60;
const SERVING_NODE_GRACE_MIN = 15;

/**
 * Where the namespace's Pods run: every Pod selects the node pool and sits on one of its nodes, and
 * the running API Pods are spread over two or more zones. A finished job Pod whose node Karpenter
 * has already removed is counted, not failed. `nodeNames` are the nodes to check the subnets of.
 *
 * `serving` names the server that runs elsewhere, for some minutes of every hour: its Pod selects
 * the pool `serving.nodepool` and sits on a node of it, one Pod at most is ready, and no node of
 * that pool is older than the hour after which the pool takes it away (`serving.now`, epoch seconds).
 */
export function placementProblems(pods, nodes, { nodepool, apiName, serving }) {
  const byName = new Map(nodes.map((node) => [node.metadata.name, node]));
  const problems = [];
  const nodeNames = new Set();
  const apiZones = [];
  let goneNodes = 0;
  let apiRunning = 0;
  let servingReady = 0;

  for (const pod of pods) {
    const name = pod.metadata.name;
    const phase = pod.status?.phase;
    const isApi = pod.metadata.labels?.[APP_LABEL] === apiName && phase === 'Running';
    if (isApi) apiRunning += 1;
    if (serving && pod.metadata.labels?.[APP_LABEL] === serving.name) {
      if (pod.spec.nodeSelector?.[NODEPOOL_LABEL] !== serving.nodepool) problems.push(`Pod ${name} does not select the node pool ${serving.nodepool}`);
      if (!pod.spec.nodeName) continue;
      const node = byName.get(pod.spec.nodeName);
      if (!node) {
        if (FINISHED.has(phase)) goneNodes += 1;
        else problems.push(`the node of Pod ${name} is not in the node list`);
        continue;
      }
      nodeNames.add(node.metadata.name);
      const pool = node.metadata.labels?.[NODEPOOL_LABEL];
      if (pool !== serving.nodepool) problems.push(`Pod ${name} runs on a node of the pool ${pool ?? 'none'}`);
      if (phase === 'Running' && (pod.status?.conditions ?? []).some((condition) => condition.type === 'Ready' && condition.status === 'True')) servingReady += 1;
      continue;
    }
    if (pod.spec.nodeSelector?.[NODEPOOL_LABEL] !== nodepool) problems.push(`Pod ${name} does not select the node pool ${nodepool}`);
    if (!pod.spec.nodeName) continue;
    const node = byName.get(pod.spec.nodeName);
    if (!node) {
      if (FINISHED.has(phase)) goneNodes += 1;
      else problems.push(`the node of Pod ${name} is not in the node list`);
      continue;
    }
    nodeNames.add(node.metadata.name);
    const pool = node.metadata.labels?.[NODEPOOL_LABEL];
    if (pool !== nodepool) problems.push(`Pod ${name} runs on a node of the pool ${pool ?? 'none'}`);
    if (isApi) apiZones.push(node.metadata.labels?.[ZONE_LABEL] ?? 'unknown');
  }

  const zones = [...new Set(apiZones)].sort();
  if (apiRunning < 2) problems.push(`${apiRunning} API Pod(s) running (need 2 or more)`);
  else if (apiZones.length < 2) problems.push(`${apiZones.length} API Pod(s) on a known node (need 2 or more)`);
  else if (zones.length < 2) problems.push(`the ${apiZones.length} running API Pods are in ${zones.length} zone(s)`);
  if (servingReady > 1) problems.push(`${servingReady} serving Pods ready (need 1 at most)`);
  for (const node of serving ? nodes : []) {
    if (node.metadata.labels?.[NODEPOOL_LABEL] !== serving.nodepool) continue;
    const age = Math.floor((serving.now - Date.parse(node.metadata.creationTimestamp) / 1000) / 60);
    if (age > SERVING_NODE_MIN + SERVING_NODE_GRACE_MIN) problems.push(`a node of the pool ${serving.nodepool} is ${age} min old (it goes after ${SERVING_NODE_MIN})`);
  }

  return { problems, nodeNames: [...nodeNames].sort(), apiZones: zones, goneNodes, servingReady };
}

/**
 * What an instrumentation webhook leaves in a Pod. The manifests declare one container and no init
 * container, so any init container, a second container or an OTEL_ setting was injected.
 */
export function injectionProblems(pods) {
  const problems = [];
  for (const pod of pods) {
    const name = pod.metadata.name;
    for (const init of pod.spec.initContainers ?? []) problems.push(`Pod ${name} has the init container ${init.name}`);
    const containers = pod.spec.containers ?? [];
    if (containers.length !== 1) problems.push(`Pod ${name} has ${containers.length} containers (want 1): ${containers.map((c) => c.name).join(', ')}`);
    for (const container of containers) {
      for (const setting of container.env ?? []) {
        if (setting.name.startsWith('OTEL_')) problems.push(`Pod ${name} carries the setting ${setting.name}`);
      }
    }
  }
  return problems;
}

/** The /assets/ files a page names, each once, in the order of the page. */
export function assetPaths(html) {
  const paths = [];
  for (const found of html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)) {
    if (!paths.includes(found[1])) paths.push(found[1]);
  }
  return paths;
}

/**
 * How many cells of the score chart hold a placement score: the chart lists every cell that has a
 * value in a table for screen readers, and a score is a whole number from 1 to 10.
 */
export function scoreCellCount(texts) {
  if (!Array.isArray(texts)) return 0;
  return texts.filter((text) => /^(?:[1-9]|10)$/.test(String(text ?? '').trim())).length;
}

/**
 * The texts of the cells the score chart lists in its table for screen readers, read once the
 * first of them is on the page: the panel is there before the snapshots are, and says only that
 * it loads. When no cell comes in time, the words of the panel tell why.
 */
export async function readScoreCells(page, timeout = 30_000) {
  const cells = page.locator('[data-chart="scores"] table td');
  const arrived = await cells
    .first()
    .waitFor({ state: 'attached', timeout })
    .then(
      () => true,
      () => false,
    );
  if (arrived) return { cells: await cells.allTextContents(), panel: '' };
  const words = await page
    .locator('[data-panel="scores"]')
    .first()
    .textContent({ timeout: 2_000 })
    .catch(() => null);
  return { cells: [], panel: (words ?? '').replace(/\s+/g, ' ').trim() };
}

/** The visitor count as /api/presence answers it. */
export function presenceProblems(body) {
  if (!body || typeof body !== 'object') return ['the answer is not an object'];
  const count = (value) => Number.isSafeInteger(value) && value >= 0;
  const time = (value) => typeof value === 'number' && Number.isFinite(value) && value > 0;
  const problems = [];
  for (const name of ['active', 'total']) {
    if (!count(body[name])) problems.push(`${name} is not a count`);
  }
  if (!(typeof body.windowSec === 'number' && body.windowSec > 0)) problems.push('windowSec is not a positive number');
  if (!time(body.asOf)) problems.push('asOf is not a time');
  if (body.since !== null && !time(body.since)) problems.push('since is neither a time nor null');
  return problems;
}

/** P10, P50 and P90 of the horizons of one series, each in order; `name` is what the series is called in a problem. */
function horizonProblems(name, horizons) {
  const list = Array.isArray(horizons) ? horizons : [];
  if (list.length !== 2) return [`${name} has ${list.length} horizon(s) (want 2)`];
  const ordered = (h) => [h.low, h.mid, h.high].every((value) => typeof value === 'number' && Number.isFinite(value)) && h.low <= h.mid && h.mid <= h.high;
  // the score is named without "has": "score 24h", "AZ zone-a 24h"
  const label = name.replace(/^the /, '');
  return list.filter((h) => !ordered(h)).map((h) => `${label} ${h.horizon}: P10, P50 and P90 are out of order`);
}

/**
 * The forecast of one type as /api/forecast answers it: there is one, it is three hours old at
 * most, every AZ has both horizons with P10 <= P50 <= P90, and the placement score has a
 * forecast or the reason why it has none.
 */
export function forecastProblems(body, { now }) {
  if (!body || typeof body !== 'object') return ['the answer is not an object'];
  const forecast = body.forecast;
  if (!forecast || typeof forecast !== 'object') return ['there is no forecast'];
  const problems = [];
  if (typeof forecast.generatedAt !== 'number' || !Number.isFinite(forecast.generatedAt)) problems.push('generatedAt is not a time');
  else if (now - forecast.generatedAt > MAX_FORECAST_AGE_SEC) problems.push(`the forecast is ${Math.floor((now - forecast.generatedAt) / 60)} min old (3 hours at most)`);
  const azs = Array.isArray(forecast.price?.azs) ? forecast.price.azs : [];
  if (azs.length === 0) problems.push('there is no price forecast');
  for (const az of azs) problems.push(...horizonProblems(`AZ ${az.az}`, az.horizons));
  if (forecast.score) problems.push(...horizonProblems('the score', forecast.score.horizons));
  else if (forecast.scoreMissing == null) problems.push('there is neither a score forecast nor a reason for none');
  return problems;
}

/**
 * The type whose forecast the live check reads: the first GPU type of the snapshot that has a
 * Spot price in an AZ. A GPU type without a price has no price forecast, and that is no defect.
 * Null when there is none.
 */
export function firstGpuTypeWithSpot(snapshot, catalog) {
  for (const entry of snapshot?.types ?? []) {
    if (catalog?.specs?.[entry.type]?.gpu == null) continue;
    if ((entry.azs ?? []).some((az) => typeof az.spot === 'number')) return entry.type;
  }
  return null;
}

/**
 * Whether the last run of a CronJob succeeded, from its status: the last success is not older
 * than the last start, or a run is going on after one that succeeded. `periodSec` is the time
 * between two starts of the job: the run before the one that is going on started that long
 * before it, so a success older than that start is not of that run.
 */
export function cronJobProblems(cronjob, { now, periodSec }) {
  if (!cronjob || typeof cronjob !== 'object') return ['the CronJob was not found'];
  const status = cronjob.status ?? {};
  const seconds = (text) => (typeof text === 'string' ? Math.floor(Date.parse(text) / 1000) : Number.NaN);
  const started = seconds(status.lastScheduleTime);
  const succeeded = seconds(status.lastSuccessfulTime);
  if (!Number.isFinite(started)) return ['the job has not run yet'];
  if (!Number.isFinite(succeeded)) return ['no run of the job has succeeded'];
  if (succeeded >= started) return [];
  const age = `the last success is ${Math.floor((now - succeeded) / 60)} min old`;
  if ((status.active ?? []).length === 0) return [`the last run did not succeed: ${age}`];
  return succeeded >= started - periodSec ? [] : [`a run is going on, and the run before it did not succeed: ${age}`];
}

/**
 * Whether the forecast was switched off as a whole (scripts/deploy.sh forecast --off, or a
 * pause): the CronJob of the forecast job and the one of its server are suspended. One of the two
 * alone is not "off": the checks of the forecast then run and name what is wrong.
 */
export function forecastOff(cronjob, server) {
  return cronjob?.spec?.suspend === true && server?.spec?.suspend === true;
}

/** What in a public answer has the form of an AWS account ID. The numbers themselves are not repeated. */
export function accountProblems(text) {
  const found = new Set(String(text).match(/(?<!\d)\d{12}(?!\d)/g) ?? []);
  return found.size === 0 ? [] : [`${found.size} number(s) with the form of an account ID`];
}

/** The targets of the chat: how long the first event and the first text of an answer may take, at the median. */
export const MAX_FIRST_EVENT_MS = 300;
export const MAX_FIRST_TEXT_MS = 2500;

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * The questions verify-live asked the chat. Each run (see `chatRunOf`) has the time to its first
 * event, the time to the first text of the answer that stays (null when it wrote none) and the
 * names of its events in order. The times are
 * judged at the median, so one slow question is not a problem; every question has to end with
 * `done`, write text and name a place on the screen (`ref`).
 */
export function chatProblems(runs) {
  if (!Array.isArray(runs) || runs.length === 0) return ['no question was asked'];
  const problems = [];
  const firstEvent = median(runs.map((run) => run.firstEventMs));
  if (firstEvent > MAX_FIRST_EVENT_MS) problems.push(`the first event took ${Math.round(firstEvent)} ms at the median (target ${MAX_FIRST_EVENT_MS})`);
  const texts = runs.map((run) => run.firstTextMs).filter((ms) => ms != null);
  if (texts.length > 0) {
    const firstText = median(texts);
    if (firstText > MAX_FIRST_TEXT_MS) problems.push(`the first text took ${Math.round(firstText)} ms at the median (target ${MAX_FIRST_TEXT_MS})`);
  }
  runs.forEach((run, i) => {
    const events = Array.isArray(run.events) ? run.events : [];
    if (events.includes('error')) problems.push(`question ${i + 1} ended with an error`);
    else if (events[events.length - 1] !== 'done') problems.push(`question ${i + 1} did not end with done`);
    if (!events.includes('ref')) problems.push(`question ${i + 1} has no ref`);
    if (run.firstTextMs == null) problems.push(`question ${i + 1} wrote no text`);
  });
  return problems;
}

/**
 * What one question of verify-live took, from its events in order (`{ name, phase?, ms }`, ms since
 * the request began). The first text is the first `delta` of the answer that stays: a `status` with
 * the phase `tool` says that the words before it were not the answer (the screen drops them), so
 * the time starts over there. This is the time `chatProblems` compares with its target.
 */
export function chatRunOf(events) {
  const run = { firstEventMs: Number.POSITIVE_INFINITY, firstTextMs: null, events: [] };
  for (const { name, phase, ms } of events) {
    if (run.events.length === 0) run.firstEventMs = ms;
    if (name === 'status' && phase === 'tool') run.firstTextMs = null;
    else if (name === 'delta' && run.firstTextMs === null) run.firstTextMs = ms;
    run.events.push(name);
  }
  return run;
}
