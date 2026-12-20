#!/usr/bin/env node
// Checks the deployed Spot Monitor the way a person reaches it: through CloudFront, with a login.
//
//   node scripts/verify-live.mjs
//
// It reads infra/env.local.sh and the two stacks, asks the app without a login, creates one
// temporary user (spot-monitor-e2e-<6 hex>) whose random password exists only in this process,
// signs in on the Cognito page, reads the snapshot of every Region, and then looks at the ALB,
// the Pods and their nodes. The user is deleted also when a check fails. The CloudFront address,
// the Cognito domain and every identifier are masked in everything it prints.
//
// Exit code: 0 when every check passes, 1 when one fails, 2 when the checks could not start.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assetPaths, hasIgwRoute, ingressRuleProblems, injectionProblems, makeMask, parseEnvFile, placementProblems, snapshotProblems } from './verify-lib.mjs';

// the names scripts/deploy.sh and scripts/preflight.sh use (scripts/infra.test.mjs compares them)
const CORE_STACK = 'spot-monitor-core';
const EDGE_STACK = 'spot-monitor-edge';
const NAMESPACE = 'spot-monitor';
const ALB_NAME = 'spot-monitor-icn-private';
const API_NAME = 'spot-monitor-api';
const NODEPOOL = 'general';
const USER_PREFIX = 'spot-monitor-e2e-';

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

// Runs a command and returns the JSON it prints. `input` goes to standard input, so a password
// is never an argument. The AWS CLI opens /dev/stdin by path, which fails on the socket Node.js
// gives a child as its standard input; `cat |` puts a real pipe in between.
function run(command, args, label, input) {
  return new Promise((done, fail) => {
    const options = { env: { ...process.env, AWS_PAGER: '' } };
    const child = input === undefined ? spawn(command, args, options) : spawn('bash', ['-c', `cat | ${command} "$@"`, command, ...args], options);
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    child.stderr.on('data', (chunk) => (err += chunk));
    child.stdin.on('error', () => {}); // a child that ends before it reads its input
    child.on('error', fail);
    child.on('close', (code) => {
      if (code !== 0) return fail(new Error(`${label}: ${flat(err).slice(0, 300)}`));
      try {
        done(out.trim() ? JSON.parse(out) : null);
      } catch {
        fail(new Error(`${label}: the answer is not JSON`));
      }
    });
    child.stdin.end(input ?? '');
  });
}
const aws = (args, input) => run('aws', [...args, '--region', REGION, '--output', 'json'], `aws ${args[0]} ${args[1]}`, input);
// the context is named on every call; the current context of the kubeconfig is never used
const kube = (args) => run('kubectl', ['--context', env.KUBE_CONTEXT, ...args, '-o', 'json'], `kubectl ${args.join(' ')}`);

async function stackOutput(stack, key) {
  const found = await aws(['cloudformation', 'describe-stacks', '--stack-name', stack]);
  const value = found?.Stacks?.[0]?.Outputs?.find((output) => output.OutputKey === key)?.OutputValue;
  if (!value) throw new Error(`the stack ${stack} has no output ${key}`);
  return value;
}

let domain = '';
let cognito = '';
let pool = '';
try {
  domain = await stackOutput(EDGE_STACK, 'DistributionDomainName');
  cognito = await stackOutput(CORE_STACK, 'CognitoDomain');
  pool = await stackOutput(CORE_STACK, 'UserPoolId');
} catch (error) {
  stop(`The deployment could not be read: ${mask(flat(error.message))}`);
}
hide(domain, '<address>');
hide(cognito, '<cognito>');
hide(pool, '<pool>');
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

// One request as a browser sends it, without following a redirect.
const get = (path, cookie) => fetch(`${base}${path}`, { redirect: 'manual', headers: cookie ? { cookie } : {}, signal: AbortSignal.timeout(30_000) });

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

// ---------------------------------------------------------------- without a login
await check(`without a login the snapshot of ${REGION} is refused`, async () => {
  const response = await get(`/api/snapshot/${REGION}`);
  expect(response.status === 401, `status ${response.status}, not 401`);
  return 'status 401';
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

// ---------------------------------------------------------------- with a login
let user = null;
async function createUser() {
  const name = `${USER_PREFIX}${randomBytes(3).toString('hex')}`;
  // upper case, lower case and a digit are certain; the rest is random
  const password = `Aa1${randomBytes(24).toString('base64url')}`;
  hide(password, '<password>');
  await aws(['cognito-idp', 'admin-create-user', '--user-pool-id', pool, '--username', name, '--message-action', 'SUPPRESS']);
  user = { name, password };
  // the argument names standard input; the password itself travels there
  await aws(['cognito-idp', 'admin-set-user-password', '--user-pool-id', pool, '--username', name, '--permanent', '--password', 'file:///dev/stdin'], password);
}

let page = null;
let cookie = '';
let submitted = false; // browser errors count from the moment the sign-in form is sent
const browserProblems = [];
const note = (text) => {
  if (submitted && page && new URL(page.url()).hostname === domain) browserProblems.push(flat(text).slice(0, 200));
};
let pods = [];

const browser = await chromium.launch();
try {
  await check('a temporary user signs in on the Cognito page', async () => {
    await createUser();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    page = await context.newPage();
    page.on('pageerror', (error) => note(`pageerror ${error.message}`));
    page.on('console', (message) => {
      if (message.type() === 'error') note(message.text());
    });
    // the page asks the API, is refused and goes to the login by itself
    await page.goto(`${base}/`);
    await page.waitForURL((url) => url.hostname === cognito, { timeout: 30_000 });
    // The page holds one form per screen width: only one is visible. A newer sign-in page
    // asks for the name first and the password on a second step.
    await page.locator('input[name="username"]:visible').first().fill(user.name);
    const password = page.locator('input[name="password"]:visible').first();
    if (!(await password.count())) {
      await page.locator('button[type="submit"]:visible, input[type="submit"]:visible').first().click();
      await password.waitFor({ timeout: 15_000 });
    }
    await password.fill(user.password);
    submitted = true;
    await page.locator('input[name="signInSubmitButton"]:visible, button[type="submit"]:visible, input[type="submit"]:visible').first().click();
    await page.waitForURL((url) => url.hostname === domain && !url.pathname.startsWith('/auth/'), { timeout: 30_000 });
    cookie = (await context.cookies(base)).map((item) => `${item.name}=${item.value}`).join('; ');
    const me = await get('/api/me', cookie);
    expect(me.status === 200, `/api/me answers ${me.status} after the sign-in`);
    return '/api/me answers 200';
  });

  await check('the status table shows rows', async () => {
    expect(page !== null && cookie !== '', 'nobody is signed in');
    await page.locator('tr[data-type]').first().waitFor({ timeout: 30_000 });
    const rows = await page.locator('tr[data-type]').count();
    await sleep(1_000); // errors that arrive just after the first rows
    expect(browserProblems.length === 0, `${browserProblems.length} browser error(s), the first: ${browserProblems[0]}`);
    return `${rows} rows on the screen, no browser error`;
  });

  for (const { code } of config.regions) {
    await check(`the snapshot of ${code}`, async () => {
      const response = await get(`/api/snapshot/${code}`, cookie);
      expect(response.status === 200, `status ${response.status}`);
      const snapshot = await response.json().catch(() => null);
      const now = Math.floor(Date.now() / 1000);
      const problems = snapshotProblems(snapshot, { region: code, now, encoding: response.headers.get('content-encoding') });
      expect(problems.length === 0, problems.join('; '));
      return `${snapshot.types.length} types, prices ${Math.floor((now - snapshot.pricesAt) / 60)} min old, gzip`;
    });
  }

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

  await check(`every Pod is on a ${NODEPOOL} node in a private subnet, the API Pods in two zones`, async () => {
    pods = (await kube(['-n', NAMESPACE, 'get', 'pods']))?.items ?? [];
    expect(pods.length > 0, `the namespace ${NAMESPACE} has no Pod`);
    const nodes = (await kube(['get', 'nodes']))?.items ?? [];
    const placed = placementProblems(pods, nodes, { nodepool: NODEPOOL, apiName: API_NAME });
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
    return `${pods.length} Pods on ${placed.nodeNames.length} node(s) in ${new Set(subnets).size} private subnet(s); API Pods in ${placed.apiZones.join(' and ')}${gone}`;
  });

  await check('no Pod carries injected instrumentation', async () => {
    expect(pods.length > 0, 'the Pods could not be read');
    const problems = injectionProblems(pods);
    expect(problems.length === 0, problems.slice(0, 4).join('; '));
    return `${pods.length} Pods with one container each and no init container`;
  });
} finally {
  // Whatever happened: the user of this run does not stay behind.
  if (user) {
    try {
      await aws(['cognito-idp', 'admin-delete-user', '--user-pool-id', pool, '--username', user.name]);
    } catch (error) {
      fail(`the user ${user.name} could not be deleted: ${flat(error.message).slice(0, 200)}`);
    }
  }
  await browser.close();
}

await check('no temporary user is left in the user pool', async () => {
  const listed = await aws(['cognito-idp', 'list-users', '--user-pool-id', pool, '--filter', `username ^= "${USER_PREFIX}"`]);
  const left = listed?.Users?.length ?? 0;
  expect(left === 0, `${left} user(s) named ${USER_PREFIX}… are left; delete them with aws cognito-idp admin-delete-user`);
  return user ? '1 created and deleted' : 'none was created';
});

if (browserProblems.length) {
  console.log('');
  console.log(`Browser errors seen (${browserProblems.length}):`);
  for (const problem of [...new Set(browserProblems)].slice(0, 10)) console.log(`- ${mask(problem)}`);
}
console.log('');
console.log(fails === 0 ? 'Result: all checks passed.' : `Result: ${fails} check(s) failed.`);
process.exit(fails === 0 ? 0 : 1);
