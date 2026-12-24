// The judgements scripts/verify-live.mjs makes on what the deployed app, the ALB and the cluster answer.
import { describe, expect, it } from 'vitest';
import { chatProblems } from './verify-lib.mjs';
import { chatRunOf } from './verify-lib.mjs';
import { accountProblems, assetPaths, cronJobProblems, firstGpuTypeWithSpot, forecastOff, forecastProblems, hasIgwRoute, ingressRuleProblems, injectionProblems, makeMask, modelCatalogProblems, parseEnvFile, placementProblems, presenceProblems, readScoreCells, scoreCellCount, snapshotProblems } from './verify-lib.mjs';

describe('parseEnvFile', () => {
  it('reads the export lines of the local env file and nothing else', () => {
    const text = '# Written by preflight\nexport AWS_REGION="xx-test-1"\nexport ALB_SUBNET_IDS="subnet-a,subnet-b"\necho no\nexport EMPTY=""\n';
    expect(parseEnvFile(text)).toEqual({ AWS_REGION: 'xx-test-1', ALB_SUBNET_IDS: 'subnet-a,subnet-b', EMPTY: '' });
  });

  it('reads a line that ends with a comment, as the example file has them', () => {
    expect(parseEnvFile('export VPC_ID="vpc-a"   # VPC of the cluster\n')).toEqual({ VPC_ID: 'vpc-a' });
  });
});

describe('makeMask', () => {
  it('replaces the given values and anything with the form of an identifier', () => {
    const mask = makeMask([['app.example.test', '<address>'], ['', '<never>']]);
    const text = 'https://app.example.test/x arn:aws:iam::111122223333:role/r sg-0123456789abcdef0 subnet-0123456789abcdef0 vpc-0123456789abcdef0 i-0123456789abcdef0 d111111abcdef8.cloudfront.net';
    expect(mask(text)).toBe('https://<address>/x <arn> <sg> <subnet> <vpc> <instance> <cloudfront>');
    expect(mask('account 111122223333, pool ap-northeast-2_AbCdEfGhI')).toBe('account <account>, pool <pool>');
  });
});

describe('snapshotProblems', () => {
  const now = 1_797_700_000;
  const types = Array.from({ length: 500 }, (_, i) => ({ type: `t${i}` }));
  const good = { region: 'r1', pricesAt: now - 1799, types };
  const check = (snapshot, encoding = 'gzip') => snapshotProblems(snapshot, { region: 'r1', now, encoding });

  it('accepts prices under 30 minutes old, 500 types and a gzip body', () => {
    expect(check(good)).toEqual([]);
  });

  it('names prices that are 30 minutes old or were never collected', () => {
    expect(check({ ...good, pricesAt: now - 1801 })).toEqual(['prices are 30 min old (limit 30)']);
    expect(check({ ...good, pricesAt: null })).toEqual(['prices were never collected']);
  });

  it('names a short type list, a body that is not gzip and a snapshot of another region', () => {
    expect(check({ ...good, types: types.slice(1) })).toEqual(['499 types (need 500 or more)']);
    expect(check(good, null)).toEqual(['content-encoding is missing, not gzip']);
    expect(check({ ...good, region: 'r2' })).toEqual(['the snapshot is for r2']);
    expect(check(null)).toEqual(['the answer is not a snapshot']);
  });
});

describe('ingressRuleProblems', () => {
  const rule = (over = {}) => ({ IsEgress: false, IpProtocol: 'tcp', FromPort: 80, ToPort: 80, ReferencedGroupInfo: { GroupId: 'sg-origin' }, ...over });

  it('accepts exactly one inbound rule: port 80 from the VPC origin group', () => {
    expect(ingressRuleProblems([rule(), { IsEgress: true, IpProtocol: 'tcp', FromPort: 8080, ToPort: 8080 }], 'sg-origin')).toEqual([]);
  });

  it('names a missing rule and a second rule', () => {
    expect(ingressRuleProblems([{ IsEgress: true }], 'sg-origin')).toEqual(['0 inbound rules (want 1)']);
    expect(ingressRuleProblems([rule(), rule()], 'sg-origin')).toEqual(['2 inbound rules (want 1)']);
  });

  it('names a rule for an address range, another port or another group', () => {
    expect(ingressRuleProblems([rule({ ReferencedGroupInfo: undefined, CidrIpv4: '0.0.0.0/0' })], 'sg-origin')).toEqual(['the inbound rule is not from the VPC origin group']);
    expect(ingressRuleProblems([rule({ FromPort: 443, ToPort: 443 })], 'sg-origin')).toEqual(['the inbound rule is tcp 443-443, not tcp 80']);
    expect(ingressRuleProblems([rule({ ReferencedGroupInfo: { GroupId: 'sg-other' } })], 'sg-origin')).toEqual(['the inbound rule is not from the VPC origin group']);
    expect(ingressRuleProblems([rule({ IpProtocol: '-1', FromPort: -1, ToPort: -1 })], 'sg-origin')).toEqual(['the inbound rule is -1 -1--1, not tcp 80']);
  });
});

describe('hasIgwRoute', () => {
  it('finds a route to an internet gateway, default or not', () => {
    expect(hasIgwRoute({ Routes: [{ GatewayId: 'local' }, { NatGatewayId: 'nat-1', DestinationCidrBlock: '0.0.0.0/0' }] })).toBe(false);
    expect(hasIgwRoute({ Routes: [{ GatewayId: 'local' }, { GatewayId: 'igw-1', DestinationCidrBlock: '0.0.0.0/0' }] })).toBe(true);
    expect(hasIgwRoute({ Routes: [{ GatewayId: 'igw-1', DestinationCidrBlock: '198.51.100.0/24' }] })).toBe(true);
  });

  it('counts a route table that could not be read as public', () => {
    expect(hasIgwRoute(undefined)).toBe(true);
  });
});

describe('placementProblems', () => {
  const node = (name, zone, pool = 'general') => ({ metadata: { name, labels: { 'karpenter.sh/nodepool': pool, 'topology.kubernetes.io/zone': zone } } });
  const pod = (name, nodeName, over = {}) => ({
    metadata: { name, labels: { 'app.kubernetes.io/name': over.app ?? 'spot-monitor-api' } },
    spec: { nodeName, nodeSelector: over.selector ?? { 'karpenter.sh/nodepool': 'general' }, containers: [{ name: 'api' }] },
    status: { phase: over.phase ?? 'Running' },
  });
  const nodes = [node('n1', 'zone-a'), node('n2', 'zone-b'), node('n3', 'zone-a', 'gpu')];
  const options = { nodepool: 'general', apiName: 'spot-monitor-api' };

  it('accepts two API Pods in two zones and a job Pod, all on nodes of the node pool', () => {
    const found = placementProblems([pod('a', 'n1'), pod('b', 'n2'), pod('job', 'n1', { app: 'spot-monitor-prices', phase: 'Succeeded' })], nodes, options);
    expect(found.problems).toEqual([]);
    expect(found.nodeNames).toEqual(['n1', 'n2']);
    expect(found.apiZones).toEqual(['zone-a', 'zone-b']);
  });

  it('names API Pods that share a zone, and fewer than two running', () => {
    expect(placementProblems([pod('a', 'n1'), pod('b', 'n1')], nodes, options).problems).toEqual(['the 2 running API Pods are in 1 zone(s)']);
    expect(placementProblems([pod('a', 'n1'), pod('b', 'n2', { phase: 'Pending' })], nodes, options).problems).toEqual(['1 API Pod(s) running (need 2 or more)']);
  });

  it('names a Pod on a node of another pool and a Pod without the node selector', () => {
    expect(placementProblems([pod('a', 'n1'), pod('b', 'n2'), pod('c', 'n3', { app: 'spot-monitor-scores' })], nodes, options).problems).toEqual(['Pod c runs on a node of the pool gpu']);
    expect(placementProblems([pod('a', 'n1'), pod('b', 'n2', { selector: {} })], nodes, options).problems).toEqual(['Pod b does not select the node pool general']);
  });

  it('does not fail a finished Pod whose node is gone', () => {
    const found = placementProblems([pod('a', 'n1'), pod('b', 'n2'), pod('old', 'n9', { app: 'spot-monitor-prices', phase: 'Succeeded' })], nodes, options);
    expect(found.problems).toEqual([]);
    expect(found.goneNodes).toBe(1);
  });

  it('names a running Pod whose node is not in the node list', () => {
    expect(placementProblems([pod('a', 'n1'), pod('b', 'n9')], nodes, options).problems).toEqual(['the node of Pod b is not in the node list', '1 API Pod(s) on a known node (need 2 or more)']);
  });
});

describe('injectionProblems', () => {
  const pod = (name, spec) => ({ metadata: { name }, spec: { containers: [{ name: 'api', image: 'registry/app:1' }], ...spec } });

  it('accepts Pods with their one container and no init container', () => {
    expect(injectionProblems([pod('a', {}), pod('b', { initContainers: [] })])).toEqual([]);
  });

  it('names an OpenTelemetry init container and a second container', () => {
    expect(injectionProblems([pod('a', { initContainers: [{ name: 'opentelemetry-auto-instrumentation-nodejs', image: 'x' }] })])).toEqual(['Pod a has the init container opentelemetry-auto-instrumentation-nodejs']);
    expect(injectionProblems([pod('a', { initContainers: [{ name: 'init', image: 'ghcr.io/open-telemetry/opentelemetry-operator/autoinstrumentation-nodejs:1' }] })])).toEqual(['Pod a has the init container init']);
    expect(injectionProblems([pod('a', { containers: [{ name: 'api' }, { name: 'istio-proxy' }] })])).toEqual(['Pod a has 2 containers (want 1): api, istio-proxy']);
  });

  it('names injected instrumentation settings of a container', () => {
    const env = [{ name: 'TABLE_NAME', value: 't' }, { name: 'OTEL_SERVICE_NAME', value: 'x' }];
    expect(injectionProblems([pod('a', { containers: [{ name: 'api', env }] })])).toEqual(['Pod a carries the setting OTEL_SERVICE_NAME']);
  });
});

describe('assetPaths', () => {
  it('lists the /assets/ files a page names, each once', () => {
    const html = '<script type="module" src="/assets/index-AbC123.js"></script><link rel="stylesheet" href="/assets/index-x9.css"><link rel="modulepreload" href="/assets/index-AbC123.js"><script src="/boot.js"></script>';
    expect(assetPaths(html)).toEqual(['/assets/index-AbC123.js', '/assets/index-x9.css']);
  });
});

describe('presenceProblems', () => {
  const numbers = { active: 2, total: 31, since: 1_797_000_000, asOf: 1_797_700_000, windowSec: 90 };

  it('accepts whole numbers and a start time or none yet', () => {
    expect(presenceProblems(numbers)).toEqual([]);
    expect(presenceProblems({ active: 0, total: 0, since: null, asOf: 1_797_700_000, windowSec: 90 })).toEqual([]);
  });

  it('does not judge the two counts against each other: a visit whose count failed to be written is still an active browser', () => {
    expect(presenceProblems({ ...numbers, active: 40 })).toEqual([]);
  });

  it('names what is not a count and an answer that is no object', () => {
    expect(presenceProblems(null)).toEqual(['the answer is not an object']);
    expect(presenceProblems({ ...numbers, active: '2', total: -1 })).toEqual(['active is not a count', 'total is not a count']);
    expect(presenceProblems({ ...numbers, windowSec: 0, asOf: null, since: 'yesterday' })).toEqual(['windowSec is not a positive number', 'asOf is not a time', 'since is neither a time nor null']);
  });
});

describe('scoreCellCount', () => {
  it('counts the cells of the score chart that hold a placement score', () => {
    expect(scoreCellCount(['9', ' 8 ', '10', '1'])).toBe(4);
    expect(scoreCellCount([])).toBe(0);
  });

  it('does not count what is not a whole score from 1 to 10', () => {
    expect(scoreCellCount(['', '-', '0', '11', '7.5', 'NaN', '점수 없음', null, undefined])).toBe(0);
    expect(scoreCellCount('9')).toBe(0);
  });
});

describe('modelCatalogProblems', () => {
  const good = { builtAt: 1_797_700_000, models: [{ id: 'owner/name' }], skipped: [] };

  it('accepts one model or more in a catalog under two days old', () => {
    expect(modelCatalogProblems(good, '0')).toEqual([]);
    expect(modelCatalogProblems({ ...good, models: [{ id: 'a/b' }, { id: 'c/d' }] }, '172799')).toEqual([]);
  });

  it('names an empty model list and an answer that is no catalog', () => {
    expect(modelCatalogProblems({ ...good, models: [] }, '60')).toEqual(['0 models (need 1 or more)']);
    expect(modelCatalogProblems(null, '60')).toEqual(['the answer is not a model catalog']);
    expect(modelCatalogProblems({ error: 'models-not-ready' }, null)).toEqual(['the answer is not a model catalog']);
  });

  it('names a catalog that is two days old and an answer that does not say its age', () => {
    expect(modelCatalogProblems(good, '172800')).toEqual(['the catalog is 48 h old (limit 48)']);
    expect(modelCatalogProblems(good, '260000')).toEqual(['the catalog is 72 h old (limit 48)']);
    expect(modelCatalogProblems(good, null)).toEqual(['x-data-age is missing']);
    expect(modelCatalogProblems(good, 'soon')).toEqual(['x-data-age is missing']);
    expect(modelCatalogProblems(good, '')).toEqual(['x-data-age is missing']);
  });
});

describe('accountProblems', () => {
  it('accepts times, counts and text without an identifier', () => {
    expect(accountProblems(JSON.stringify({ asOf: 1_797_700_000, ms: 1_797_700_000_123, err: 'AccessDenied for arn:aws:sts::<account>:assumed-role/<role>' }))).toEqual([]);
  });

  it('names an account ID, alone or inside an ARN, without repeating it', () => {
    const account = '1'.repeat(12);
    expect(accountProblems(`{"err":"User: arn:aws:sts::${account}:assumed-role/x is not authorized"}`)).toEqual(['1 number(s) with the form of an account ID']);
    expect(accountProblems(`a ${account} b ${'2'.repeat(12)}`)).toEqual(['2 number(s) with the form of an account ID']);
    expect(accountProblems(`a ${account}`).join(' ')).not.toContain(account);
  });
});

describe('readScoreCells', () => {
  // a page whose score chart has its cells only after the wait for the first of them: the panel is there before the snapshots are
  const fakePage = ({ cells, panel, arrive }) => {
    let waited = false;
    const cellLocator = {
      first: () => ({
        waitFor: async () => {
          if (!arrive) throw new Error('Timeout 30000ms exceeded');
          waited = true;
        },
      }),
      allTextContents: async () => (waited ? cells : []),
    };
    const panelLocator = { first: () => ({ textContent: async () => panel }) };
    return { locator: (selector) => (selector.includes('table td') ? cellLocator : panelLocator) };
  };

  it('reads the cells once the first of them is on the page, not before', async () => {
    expect(await readScoreCells(fakePage({ cells: ['9', '8', 'H100 IAD'], panel: 'x', arrive: true }))).toEqual({ cells: ['9', '8', 'H100 IAD'], panel: '' });
  });

  it('has no cell and the words of the panel when none comes in time', async () => {
    const page = fakePage({ cells: ['9'], panel: '  GPU 모델별 placement score\n  불러오는 중 ', arrive: false });
    expect(await readScoreCells(page, 10)).toEqual({ cells: [], panel: 'GPU 모델별 placement score 불러오는 중' });
    expect(await readScoreCells(fakePage({ cells: [], panel: null, arrive: false }), 10)).toEqual({ cells: [], panel: '' });
  });
});

describe('placementProblems with a serving server', () => {
  const NOW = Date.parse('2026-12-24T10:40:00Z') / 1000;
  const POOL = 'spot-monitor-gpu';
  const node = (name, zone, pool = 'general', created = '2026-12-20T00:00:00Z') => ({
    metadata: { name, creationTimestamp: created, labels: { 'karpenter.sh/nodepool': pool, 'topology.kubernetes.io/zone': zone } },
  });
  const pod = (name, nodeName, over = {}) => ({
    metadata: { name, labels: { 'app.kubernetes.io/name': over.app ?? 'spot-monitor-api' } },
    spec: { nodeName, nodeSelector: over.selector ?? { 'karpenter.sh/nodepool': 'general' }, containers: [{ name: 'main' }] },
    status: { phase: over.phase ?? 'Running', conditions: [{ type: 'Ready', status: over.ready === false ? 'False' : 'True' }] },
  });
  const serving = (nodeName, over = {}) => pod(over.name ?? 'chronos', nodeName, { app: 'spot-monitor-chronos', selector: { 'karpenter.sh/nodepool': POOL }, ...over });
  const general = [node('n1', 'zone-a'), node('n2', 'zone-b')];
  const nodes = [...general, node('g1', 'zone-a', POOL, '2026-12-24T10:20:30Z')];
  const plain = { nodepool: 'general', apiName: 'spot-monitor-api' };
  const options = { ...plain, serving: { name: 'spot-monitor-chronos', nodepool: POOL, now: NOW } };
  const api = [pod('a', 'n1'), pod('b', 'n2')];

  it('lets the serving Pod, and no other, run on a node of its own pool', () => {
    const found = placementProblems([...api, serving('g1')], nodes, options);
    expect(found.problems).toEqual([]);
    expect(found.nodeNames).toEqual(['g1', 'n1', 'n2']);
    expect(found.servingReady).toBe(1);
    expect(placementProblems([...api, serving('g1'), pod('job', 'g1', { app: 'spot-monitor-forecast' })], nodes, options).problems).toEqual([`Pod job runs on a node of the pool ${POOL}`]);
  });

  it('wants no serving Pod between two forecasts: it is gone, waits for a node, or has ended with its node', () => {
    expect(placementProblems(api, general, options)).toMatchObject({ problems: [], servingReady: 0 });
    expect(placementProblems([...api, serving(undefined, { phase: 'Pending', ready: false })], general, options).problems).toEqual([]);
    expect(placementProblems([...api, serving('g0', { phase: 'Succeeded', ready: false })], general, options)).toMatchObject({ problems: [], goneNodes: 1, nodeNames: ['n1', 'n2'] });
  });

  it('names a serving Pod on another node, one that does not select its pool, and one whose node is missing while it runs', () => {
    expect(placementProblems([...api, serving('n1')], nodes, options).problems).toEqual(['Pod chronos runs on a node of the pool general']);
    expect(placementProblems([...api, serving('g1', { selector: { 'node-pool': 'gpu' } })], nodes, options).problems).toEqual([`Pod chronos does not select the node pool ${POOL}`]);
    expect(placementProblems([...api, serving('g0')], nodes, options).problems).toEqual(['the node of Pod chronos is not in the node list']);
  });

  it('names a second serving Pod that is ready', () => {
    expect(placementProblems([...api, serving('g1'), serving('g1', { name: 'chronos-2' })], nodes, options).problems).toEqual(['2 serving Pods ready (need 1 at most)']);
    // a Pod that has ended can still carry the condition of its last moment
    expect(placementProblems([...api, serving('g1'), serving('g1', { name: 'chronos-2', phase: 'Failed' })], nodes, options).problems).toEqual([]);
  });

  it('names a GPU node that stayed: the pool takes one away after an hour, and it costs money for every hour', () => {
    const old = node('g1', 'zone-a', POOL, '2026-12-24T09:20:00Z');
    expect(placementProblems(api, [...general, old], options).problems).toEqual([`a node of the pool ${POOL} is 80 min old (it goes after 60)`]);
    // the last minutes of a node that is being taken away
    expect(placementProblems(api, [...general, node('g1', 'zone-a', POOL, '2026-12-24T09:32:00Z')], options).problems).toEqual([]);
  });

  it('asks nothing about a serving Pod when none is named: a Pod on the GPU pool is then a problem', () => {
    const found = placementProblems([...api, serving('g1')], nodes, plain);
    expect(found.problems).toEqual(['Pod chronos does not select the node pool general', `Pod chronos runs on a node of the pool ${POOL}`]);
    expect(found.servingReady).toBe(0);
  });
});

describe('forecastProblems', () => {
  const NOW = 1_797_700_000;
  const horizons = (low, mid, high) => [{ horizon: '24h', low, mid, high }, { horizon: '7d', low, mid, high }];
  const body = (over = {}) => ({
    forecast: {
      type: 'g6e.4xlarge', generatedAt: NOW - 1800,
      price: { azs: [{ az: 'zone-a', horizons: horizons(0.9, 1, 1.1) }, { az: 'zone-c', horizons: horizons(0.8, 0.8, 0.8) }], lowestAz: 'zone-c', skipped: [] },
      score: { horizons: horizons(5, 6, 8) }, scoreMissing: null,
      ...over,
    },
    usage: { day: '2026-12-19', used: 0, limit: 300 },
    profile: null,
  });
  const problems = (over) => forecastProblems(body(over), { now: NOW });

  it('accepts a forecast of the last three hours with two ordered horizons for every AZ, with a score or the reason for none', () => {
    expect(problems()).toEqual([]);
    expect(problems({ generatedAt: NOW - 3 * 3600 })).toEqual([]);
    expect(problems({ score: null, scoreMissing: 'no-config' })).toEqual([]);
  });

  it('names an answer without a forecast', () => {
    expect(forecastProblems(null, { now: NOW })).toEqual(['the answer is not an object']);
    expect(forecastProblems({ forecast: null }, { now: NOW })).toEqual(['there is no forecast']);
  });

  it('names an old forecast, a missing horizon, a range out of order and a missing price forecast', () => {
    expect(problems({ generatedAt: NOW - 3 * 3600 - 1 })).toEqual(['the forecast is 180 min old (3 hours at most)']);
    expect(problems({ generatedAt: 'now' })).toEqual(['generatedAt is not a time']);
    expect(problems({ price: { azs: [{ az: 'zone-a', horizons: horizons(0.9, 1, 1.1).slice(0, 1) }] } })).toEqual(['AZ zone-a has 1 horizon(s) (want 2)']);
    expect(problems({ price: { azs: [{ az: 'zone-a', horizons: horizons(1.2, 1, 1.1) }] } })).toEqual(['AZ zone-a 24h: P10, P50 and P90 are out of order', 'AZ zone-a 7d: P10, P50 and P90 are out of order']);
    expect(problems({ price: { azs: [{ az: 'zone-a', horizons: horizons(0.9, 1, Number.NaN) }] } })).toEqual(['AZ zone-a 24h: P10, P50 and P90 are out of order', 'AZ zone-a 7d: P10, P50 and P90 are out of order']);
    expect(problems({ price: null })).toEqual(['there is no price forecast']);
    expect(problems({ price: { azs: [] } })).toEqual(['there is no price forecast']);
  });

  it('names a score that is missing without a reason and a score range out of order', () => {
    expect(problems({ score: null, scoreMissing: null })).toEqual(['there is neither a score forecast nor a reason for none']);
    expect(problems({ score: { horizons: horizons(9, 6, 8) } })).toEqual(['score 24h: P10, P50 and P90 are out of order', 'score 7d: P10, P50 and P90 are out of order']);
    expect(problems({ score: { horizons: [] } })).toEqual(['the score has 0 horizon(s) (want 2)']);
  });
});

describe('firstGpuTypeWithSpot', () => {
  const catalog = { specs: { 'm7g.large': { gpu: null }, 'p5.48xlarge': { gpu: { name: 'H100' } }, 'g6.xlarge': { gpu: { name: 'L4' } }, 'g5.xlarge': { gpu: { name: 'A10G' } } } };
  const type = (name, ...spots) => ({ type: name, azs: spots.map((spot, i) => ({ az: `zone-${i}`, spot })) });

  it('takes the first GPU type that has a Spot price in an AZ, not a GPU type without one', () => {
    const snapshot = { types: [type('m7g.large', 0.03), type('p5.48xlarge', null, null), type('g6.xlarge', null, 0.31), type('g5.xlarge', 0.4)] };
    expect(firstGpuTypeWithSpot(snapshot, catalog)).toBe('g6.xlarge');
  });
  it('has no type when no GPU type has a Spot price, or the answers are not what they should be', () => {
    expect(firstGpuTypeWithSpot({ types: [type('m7g.large', 0.03), type('p5.48xlarge', null), { type: 'g6.xlarge' }] }, catalog)).toBeNull();
    expect(firstGpuTypeWithSpot({ types: [type('g6.xlarge', 0.31)] }, {})).toBeNull();
    expect(firstGpuTypeWithSpot(null, catalog)).toBeNull();
    expect(firstGpuTypeWithSpot({ types: [type('g6.xlarge', '0.31')] }, catalog)).toBeNull();
  });
});

describe('cronJobProblems', () => {
  const NOW = Date.parse('2026-12-21T10:40:00Z') / 1000;
  const job = (status) => ({ metadata: { name: 'spot-monitor-forecast' }, status });

  const at = { now: NOW, periodSec: 3600 };

  it('accepts a job whose last run succeeded, and one that runs now after a run that succeeded', () => {
    expect(cronJobProblems(job({ lastScheduleTime: '2026-12-21T10:25:00Z', lastSuccessfulTime: '2026-12-21T10:31:00Z' }), at)).toEqual([]);
    expect(cronJobProblems(job({ lastScheduleTime: '2026-12-21T10:25:00Z', lastSuccessfulTime: '2026-12-21T09:31:00Z', active: [{ name: 'run' }] }), at)).toEqual([]);
    expect(cronJobProblems(job({ lastScheduleTime: '2026-12-21T10:25:00Z', lastSuccessfulTime: '2026-12-21T09:25:00Z', active: [{ name: 'run' }] }), at)).toEqual([]);
    expect(cronJobProblems(job({ lastScheduleTime: '2026-12-21T10:25:00Z', lastSuccessfulTime: '2026-12-21T10:25:00Z' }), at)).toEqual([]);
  });

  it('names a job that is not there, has not run, has never succeeded, or whose last run did not succeed', () => {
    expect(cronJobProblems(null, at)).toEqual(['the CronJob was not found']);
    expect(cronJobProblems(job({}), at)).toEqual(['the job has not run yet']);
    expect(cronJobProblems(job({ lastScheduleTime: '2026-12-21T10:25:00Z' }), at)).toEqual(['no run of the job has succeeded']);
    expect(cronJobProblems(job({ lastScheduleTime: '2026-12-21T10:25:00Z', lastSuccessfulTime: '2026-12-21T09:31:00Z' }), at)).toEqual(['the last run did not succeed: the last success is 69 min old']);
  });

  it('names a run that is going on after a run that did not succeed', () => {
    // the run of 09:25 left no success: the last one is of the run of 08:25
    const running = job({ lastScheduleTime: '2026-12-21T10:25:00Z', lastSuccessfulTime: '2026-12-21T08:31:00Z', active: [{ name: 'run' }] });
    expect(cronJobProblems(running, at)).toEqual(['a run is going on, and the run before it did not succeed: the last success is 129 min old']);
    expect(cronJobProblems(job({ lastScheduleTime: '2026-12-21T10:25:00Z', lastSuccessfulTime: '2026-12-21T09:24:59Z', active: [{ name: 'run' }] }), at)).toHaveLength(1);
  });
});

describe('forecastOff', () => {
  const job = (suspend) => ({ spec: { suspend } });

  it('is true only when the forecast job and the server it calls are both suspended', () => {
    expect(forecastOff(job(true), job(true))).toBe(true);
    expect(forecastOff(job(false), job(true))).toBe(false);
    expect(forecastOff(job(true), job(false))).toBe(false);
    expect(forecastOff(job(undefined), job(true))).toBe(false);
    expect(forecastOff(job(true), { spec: {} })).toBe(false);
  });

  it('is false when one of the two could not be read', () => {
    expect(forecastOff(null, job(true))).toBe(false);
    expect(forecastOff(job(true), null)).toBe(false);
    expect(forecastOff(undefined, undefined)).toBe(false);
  });
});

describe('chatProblems', () => {
  const EVENTS = ['status', 'status', 'ref', 'status', 'delta', 'delta', 'done'];
  const run = (over = {}) => ({ firstEventMs: 120, firstTextMs: 1800, events: EVENTS, ...over });

  it('accepts three questions that begin, write and end within the targets', () => {
    expect(chatProblems([run(), run({ firstEventMs: 300, firstTextMs: 2500 }), run({ firstEventMs: 90, firstTextMs: 900 })])).toEqual([]);
  });

  it('names a first event that takes more than 300 ms at the median, once', () => {
    expect(chatProblems([run({ firstEventMs: 301 }), run({ firstEventMs: 900 }), run()])).toEqual(['the first event took 301 ms at the median (target 300)']);
    // one slow question is not the median
    expect(chatProblems([run({ firstEventMs: 5000 }), run(), run()])).toEqual([]);
    // of two, the median is between them
    expect(chatProblems([run({ firstEventMs: 200 }), run({ firstEventMs: 420 })])).toEqual(['the first event took 310 ms at the median (target 300)']);
  });

  it('names a first text that takes more than 2,500 ms at the median, once', () => {
    expect(chatProblems([run({ firstTextMs: 2501 }), run({ firstTextMs: 4000 }), run()])).toEqual(['the first text took 2501 ms at the median (target 2500)']);
    expect(chatProblems([run({ firstTextMs: 9000 }), run(), run()])).toEqual([]);
  });

  it('names a question that did not end with done, and one that ended with an error', () => {
    expect(chatProblems([run(), run({ events: ['status', 'ref', 'delta'] }), run()])).toEqual(['question 2 did not end with done']);
    expect(chatProblems([run({ events: ['status', 'ref', 'error'] }), run(), run()])).toEqual(['question 1 ended with an error']);
  });

  it('names a question without a reference and one that wrote no text', () => {
    expect(chatProblems([run(), run(), run({ events: ['status', 'delta', 'done'] })])).toEqual(['question 3 has no ref']);
    expect(chatProblems([run({ firstTextMs: null, events: ['status', 'ref', 'done'] }), run(), run()])).toEqual(['question 1 wrote no text']);
  });

  it('names every problem of a run and says so when nothing was asked', () => {
    const slow = run({ firstEventMs: 800, firstTextMs: 6000 });
    expect(chatProblems([slow, slow, run({ firstEventMs: 700, firstTextMs: 5000, events: ['status', 'delta'] })])).toEqual([
      'the first event took 800 ms at the median (target 300)',
      'the first text took 6000 ms at the median (target 2500)',
      'question 3 did not end with done',
      'question 3 has no ref',
    ]);
    expect(chatProblems([])).toEqual(['no question was asked']);
    expect(chatProblems(null)).toEqual(['no question was asked']);
  });
});

describe('chatRunOf', () => {
  const at = (name, ms, phase) => ({ name, ms, ...(phase ? { phase } : {}) });

  it('times the first text of the answer that stays: the words before a tool call are not it', () => {
    const run = chatRunOf([at('delta', 400), at('status', 600, 'tool'), at('ref', 900), at('status', 950, 'answer'), at('delta', 1700), at('done', 2000)]);
    expect(run).toEqual({ firstEventMs: 400, firstTextMs: 1700, events: ['delta', 'status', 'ref', 'status', 'delta', 'done'] });
  });

  it('starts over at every tool round', () => {
    const run = chatRunOf([
      at('status', 100, 'start'), at('delta', 500), at('status', 700, 'tool'), at('ref', 800), at('status', 850, 'answer'),
      at('delta', 1300), at('status', 1500, 'tool'), at('ref', 1600), at('status', 1650, 'answer'), at('delta', 2200), at('delta', 2300), at('done', 2400),
    ]);
    expect(run.firstEventMs).toBe(100);
    expect(run.firstTextMs).toBe(2200);
  });

  it('takes the first text of an answer without a tool', () => {
    const run = chatRunOf([at('status', 80, 'start'), at('delta', 640), at('delta', 700), at('done', 900)]);
    expect(run).toEqual({ firstEventMs: 80, firstTextMs: 640, events: ['status', 'delta', 'delta', 'done'] });
  });

  it('has no first text when the only words came before a tool call, which chatProblems reports', () => {
    const run = chatRunOf([at('status', 80, 'start'), at('delta', 500), at('status', 700, 'tool'), at('error', 900)]);
    expect(run.firstTextMs).toBeNull();
    expect(chatProblems([run])).toEqual(['question 1 ended with an error', 'question 1 has no ref', 'question 1 wrote no text']);
  });

  it('has no times for a stream without an event', () => {
    expect(chatRunOf([])).toEqual({ firstEventMs: Number.POSITIVE_INFINITY, firstTextMs: null, events: [] });
  });
});
