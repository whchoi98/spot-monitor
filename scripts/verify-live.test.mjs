// Runs scripts/verify-live.mjs against a deployment that does not exist: `aws` and `kubectl` are
// fakes first in PATH and the app's address does not resolve. What is tested is what must hold on
// the day the script meets a real deployment: nobody signs in and no user is created, no
// identifier reaches the output, kubectl always names the context, and the exit code tells the
// result.
import { spawn } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));
const HOME_REGION = JSON.parse(readFileSync(join(root, 'packages', 'shared', 'src', 'config', 'regions.json'), 'utf8')).homeRegion;

// Identifiers with the form of real ones, put together here so that no file holds one.
const id = (kind, n) => `${kind}-${'0'.repeat(16)}${n}`;
const ADDRESS = 'app-under-test.invalid';
const LOGIN = 'sign-in-under-test.invalid';
const POOL = 'xx-test-1_PoolUnderTest';
const ALB_DNS = 'internal-alb-under-test.elb.invalid';
const ORIGIN_GROUP = id('sg', 9);

const FAKE_AWS = `#!/usr/bin/env node
const fs = require('node:fs');
const dir = process.env.FAKE_DIR;
const args = process.argv.slice(2);
fs.appendFileSync(dir + '/calls.log', 'aws ' + JSON.stringify(args) + '\\n');
const fixture = JSON.parse(fs.readFileSync(dir + '/fixture.json', 'utf8'));
const out = (value) => process.stdout.write(JSON.stringify(value));
const arg = (name) => args[args.indexOf(name) + 1];
switch (args[0] + ' ' + args[1]) {
  case 'cloudformation describe-stacks': out({ Stacks: [{ Outputs: fixture.outputs[arg('--stack-name')] }] }); break;
  case 'elbv2 describe-load-balancers': out(fixture.alb); break;
  case 'ec2 describe-security-group-rules': out(fixture.rules); break;
  case 'ec2 describe-route-tables': out(fixture.routes); break;
  case 'ec2 describe-instances': out(fixture.instances); break;
  default: process.stderr.write('fake aws: no answer for ' + args[0] + ' ' + args[1]); process.exit(2);
}
`;

const FAKE_KUBECTL = `#!/usr/bin/env node
const fs = require('node:fs');
const dir = process.env.FAKE_DIR;
const args = process.argv.slice(2);
fs.appendFileSync(dir + '/calls.log', 'kubectl ' + JSON.stringify(args) + '\\n');
if (args[0] !== '--context' || args[1] !== 'icn-eks-01') { process.stderr.write('fake kubectl: the context is not named'); process.exit(1); }
const fixture = JSON.parse(fs.readFileSync(dir + '/fixture.json', 'utf8'));
const rest = args.slice(2).join(' ');
if (rest === '-n spot-monitor get pods -o json') process.stdout.write(JSON.stringify(fixture.pods));
else if (rest === 'get nodes -o json') process.stdout.write(JSON.stringify(fixture.nodes));
else if (rest === '-n spot-monitor get cronjob spot-monitor-forecast -o json') process.stdout.write(JSON.stringify(fixture.cronjob));
else if (rest === '-n spot-monitor get cronjob spot-monitor-chronos -o json') process.stdout.write(JSON.stringify(fixture.server));
else { process.stderr.write('fake kubectl: no answer for ' + rest); process.exit(2); }
`;

const pod = (name, app, nodeName, phase = 'Running', selector = { 'karpenter.sh/nodepool': 'general' }) => ({
  metadata: { name, labels: { 'app.kubernetes.io/name': app } },
  spec: { nodeName, nodeSelector: selector, containers: [{ name: 'main', env: [{ name: 'TABLE_NAME', value: 't' }] }] },
  status: { phase, conditions: [{ type: 'Ready', status: phase === 'Running' ? 'True' : 'False' }] },
});
const node = (name, zone, n, pool = 'general') => ({
  metadata: { name, creationTimestamp: minutesAgo(5), labels: { 'karpenter.sh/nodepool': pool, 'topology.kubernetes.io/zone': zone } },
  spec: { providerID: `aws:///${zone}/${id('i', n)}` },
});
/** the serving Pod of the forecasts, on its GPU node: as it is for some minutes of every hour */
const servingPod = () => pod('chronos-1', 'spot-monitor-chronos', 'n3', 'Running', { 'karpenter.sh/nodepool': 'spot-monitor-gpu' });
/** five seconds more than that: the script counts whole seconds and rounds the minutes down */
const minutesAgo = (minutes) => new Date(Date.now() - minutes * 60_000 - 5_000).toISOString();
const inbound = (group) => ({ IsEgress: false, IpProtocol: 'tcp', FromPort: 80, ToPort: 80, ReferencedGroupInfo: { GroupId: group } });

function fixture(change = {}) {
  return {
    outputs: {
      'spot-monitor-edge': [{ OutputKey: 'DistributionDomainName', OutputValue: ADDRESS }],
      'spot-monitor-core': [
        { OutputKey: 'CognitoDomain', OutputValue: LOGIN },
        { OutputKey: 'UserPoolId', OutputValue: POOL },
      ],
    },
    alb: { LoadBalancers: [{ DNSName: ALB_DNS, Scheme: 'internal', SecurityGroups: [id('sg', 1), id('sg', 2)], AvailabilityZones: [{ SubnetId: id('subnet', 1) }, { SubnetId: id('subnet', 2) }] }] },
    rules: { SecurityGroupRules: [inbound(ORIGIN_GROUP), { IsEgress: true, IpProtocol: '-1', FromPort: -1, ToPort: -1, CidrIpv4: '0.0.0.0/0' }] },
    routes: { RouteTables: [{ Routes: [{ GatewayId: 'local' }, { NatGatewayId: 'nat-1', DestinationCidrBlock: '0.0.0.0/0' }] }] },
    instances: { Reservations: [{ Instances: [{ SubnetId: id('subnet', 3) }, { SubnetId: id('subnet', 4) }, { SubnetId: id('subnet', 5) }] }] },
    pods: { items: [pod('api-1', 'spot-monitor-api', 'n1'), pod('api-2', 'spot-monitor-api', 'n2'), pod('prices-1', 'spot-monitor-prices', 'n1', 'Succeeded'), servingPod()] },
    nodes: { items: [node('n1', 'zone-a', 1), node('n2', 'zone-b', 2), node('n3', 'zone-a', 3, 'spot-monitor-gpu')] },
    cronjob: { metadata: { name: 'spot-monitor-forecast' }, spec: { suspend: false }, status: { lastScheduleTime: minutesAgo(15), lastSuccessfulTime: minutesAgo(10) } },
    server: { metadata: { name: 'spot-monitor-chronos' }, spec: { suspend: false }, status: { lastScheduleTime: minutesAgo(20), lastSuccessfulTime: minutesAgo(9) } },
    ...change,
  };
}

let work = '';
const fake = () => join(work, 'fake');
const calls = () => (existsSync(join(fake(), 'calls.log')) ? readFileSync(join(fake(), 'calls.log'), 'utf8').split('\n').filter(Boolean) : []);
const envFile = (region) => `export AWS_REGION="${region}"\nexport CLUSTER_NAME="icn-eks-01"\nexport KUBE_CONTEXT="icn-eks-01"\nexport VPC_ID="${id('vpc', 1)}"\nexport VPC_ORIGIN_SG_ID="${ORIGIN_GROUP}"\n`;

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'spot-monitor-verify-'));
  for (const folder of ['scripts', 'bin', 'fake', 'infra', join('packages', 'shared', 'src', 'config'), join('packages', 'api', 'dist', 'plugins')]) mkdirSync(join(work, folder), { recursive: true });
  for (const file of ['verify-live.mjs', 'verify-lib.mjs']) cpSync(join(root, 'scripts', file), join(work, 'scripts', file));
  cpSync(join(root, 'packages', 'shared', 'src', 'config', 'regions.json'), join(work, 'packages', 'shared', 'src', 'config', 'regions.json'));
  writeFileSync(join(work, 'packages', 'api', 'dist', 'plugins', 'headers.js'), "export const SECURITY_HEADERS = { 'content-security-policy': \"default-src 'self'\" };\n");
  symlinkSync(join(root, 'node_modules'), join(work, 'node_modules')); // for @playwright/test
  writeFileSync(join(work, 'infra', 'env.local.sh'), envFile(HOME_REGION));
  mkdirSync(join(work, 'infra', 'k8s'));
  cpSync(join(root, 'infra', 'k8s', 'api.yaml'), join(work, 'infra', 'k8s', 'api.yaml')); // the chat's limit of a day is read from it
  for (const [name, text] of [['aws', FAKE_AWS], ['kubectl', FAKE_KUBECTL]]) {
    writeFileSync(join(work, 'bin', name), text);
    chmodSync(join(work, 'bin', name), 0o755);
  }
  writeFileSync(join(fake(), 'fixture.json'), JSON.stringify(fixture()));
});
afterEach(() => rmSync(work, { recursive: true, force: true }));

function verify(extra = {}, args = []) {
  return new Promise((done) => {
    const env = { ...process.env, PATH: `${join(work, 'bin')}:${process.env.PATH}`, FAKE_DIR: fake(), ...extra };
    const child = spawn(process.execPath, [join(work, 'scripts', 'verify-live.mjs'), ...args], { env });
    let out = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    child.stderr.on('data', (chunk) => (out += chunk));
    child.on('close', (code) => done({ code, out }));
  });
}

describe('scripts/verify-live.mjs', () => {
  it('stops before any call when the environment file is missing or is for another Region', async () => {
    rmSync(join(work, 'infra', 'env.local.sh'));
    const missing = await verify();
    expect(missing.code).toBe(2);
    expect(missing.out).toContain('infra/env.local.sh is missing: run scripts/preflight.sh --emit-env first.');
    writeFileSync(join(work, 'infra', 'env.local.sh'), envFile('xx-other-1'));
    const other = await verify();
    expect(other.code).toBe(2);
    expect(other.out).toContain(`infra/env.local.sh is not for the home Region ${HOME_REGION}`);
    expect(calls()).toEqual([]);
  });

  it('fails the checks of an app that does not answer, still checks the ALB and the Pods, signs nobody in and leaves no identifier behind', { timeout: 120_000 }, async () => {
    const { code, out } = await verify();
    expect(code).toBe(1);
    expect(out).toContain('[FAIL] the sign-in path leads to the status screen');
    expect(out).toContain('[FAIL] the collection status names no account');
    expect(out).toContain('[FAIL] the visitor count answers with numbers, hands out its cookie and refuses a signal of another site');
    expect(out).toContain('[FAIL] the status table shows rows without a sign-in');
    expect(out).toContain('[FAIL] the finder lists candidates');
    expect(out).toContain('[FAIL] the GPU screen gives a verdict for GPU types');
    expect(out).toContain('[FAIL] the model catalog answers with models collected in the last two days');
    // at once: a page of an error has no count to wait for
    expect(out).toContain('[FAIL] the page counts this browser as a visitor: the page is not on the site');
    expect(out).toContain('[FAIL] the collection status says the chat is on, with the limit of a day');
    expect(out).toContain('[FAIL] the chat answers three questions within its targets');
    expect(out).toContain('[FAIL] the chat panel opens from its button');
    expect(out).toContain(`[FAIL] the snapshot of ${HOME_REGION} answers without a login`);
    expect(out).toContain('[PASS] the ALB is internal and lets in only the CloudFront VPC origins on port 80: internal, 1 inbound rule over 2 security group(s): tcp 80 from the VPC origin group; 2 private subnets');
    expect(out).toContain('[FAIL] the forecast of the first GPU type of the home Region has two horizons for every AZ');
    expect(out).toContain('[FAIL] an explanation is refused without a visitor pass, and from another site');
    expect(out).toContain('[FAIL] the forecast screen shows the estimates of both horizons');
    expect(out).toContain('[PASS] every Pod is on a general node, a serving Pod on a spot-monitor-gpu node, all in private subnets, the API Pods in two zones: 4 Pods on 3 node(s) in 3 private subnet(s); API Pods in zone-a and zone-b; 1 serving Pod ready');
    expect(out).toContain('[PASS] no Pod carries injected instrumentation: 4 Pods with one container each and no init container');
    expect(out).toContain('[PASS] the last run of the forecast job succeeded: 10 min ago');
    expect(out).toContain('[PASS] the last run of the serving server ended well: 9 min ago');
    expect(out).toMatch(/Result: \d+ check\(s\) failed\./);

    // the site is open: the user pool is never asked and no user is made
    const log = calls();
    expect(log.join('\n')).not.toContain('cognito-idp');
    expect(out).not.toContain('temporary user');

    // nothing that identifies the environment is printed
    for (const secret of [ADDRESS, LOGIN, POOL, ALB_DNS, 'sg-0', 'subnet-0', 'vpc-0', 'i-0']) expect(out, secret).not.toContain(secret);
    // and no colour code of a tool it calls
    expect(out).not.toContain('\u001b[');

    // kubectl names the context every time
    const kubectl = log.filter((line) => line.startsWith('kubectl '));
    expect(kubectl.length).toBe(4);
    expect(out).not.toContain('[SKIP]');
    for (const line of kubectl) expect(line.startsWith('kubectl ["--context","icn-eks-01",')).toBe(true);
  });

  it('sends no question to the model with --no-chat and says so', { timeout: 120_000 }, async () => {
    const { code, out } = await verify({}, ['--no-chat']);
    expect(code).toBe(1);
    expect(out).toContain('[SKIP] the chat answers three questions within its targets: --no-chat, no question was sent to the model');
    expect(out).not.toContain('[FAIL] the chat answers three questions within its targets');
    // the other checks of the chat stay
    expect(out).toContain('[FAIL] the collection status says the chat is on, with the limit of a day');
    expect(out).toContain('[FAIL] the chat panel opens from its button');
  });

  it('leaves the checks of the chat out, with one line, when the manifest turns the chat off', { timeout: 120_000 }, async () => {
    const manifest = join(work, 'infra', 'k8s', 'api.yaml');
    const shipped = readFileSync(manifest, 'utf8');
    expect(shipped).toContain('{ name: CHAT_ENABLED, value: "1" }');
    writeFileSync(manifest, shipped.replace('{ name: CHAT_ENABLED, value: "1" }', '{ name: CHAT_ENABLED, value: "0" }'));
    const { code, out } = await verify();
    expect(code).toBe(1); // the app of this test does not answer: the other checks still fail
    expect(out.split('\n').filter((line) => line.includes('[SKIP]'))).toEqual(['- [SKIP] the checks of the chat: infra/k8s/api.yaml sets CHAT_ENABLED to "0"']);
    for (const name of ['the collection status says the chat is on', 'the chat answers three questions', 'the chat panel opens from its button']) expect(out).not.toContain(name);
    expect(out).toContain('[FAIL] the page counts this browser as a visitor');
  });

  it('reports a second way into the ALB and a subnet with a route to an internet gateway', { timeout: 120_000 }, async () => {
    const open = { RouteTables: [{ Routes: [{ GatewayId: 'local' }, { GatewayId: 'igw-1', DestinationCidrBlock: '0.0.0.0/0' }] }] };
    writeFileSync(join(fake(), 'fixture.json'), JSON.stringify(fixture({ rules: { SecurityGroupRules: [inbound(ORIGIN_GROUP), inbound(id('sg', 5))] }, routes: open })));
    const { code, out } = await verify();
    expect(code).toBe(1);
    expect(out).toContain('[FAIL] the ALB is internal and lets in only the CloudFront VPC origins on port 80: 2 inbound rules (want 1)');
    expect(out).toContain('[FAIL] every Pod is on a general node, a serving Pod on a spot-monitor-gpu node, all in private subnets, the API Pods in two zones: 3 node subnet(s) have a route to an internet gateway');
  });

  it('reports a GPU node that stayed, and a forecast job and a server whose last runs did not succeed', { timeout: 120_000 }, async () => {
    const base = fixture();
    const stayed = base.nodes.items.map((item) => (item.metadata.name === 'n3' ? { ...item, metadata: { ...item.metadata, creationTimestamp: minutesAgo(130) } } : item));
    const change = {
      pods: { items: base.pods.items.filter((item) => item.metadata.name !== 'chronos-1') },
      nodes: { items: stayed },
      cronjob: { metadata: { name: 'spot-monitor-forecast' }, spec: { suspend: false }, status: { lastScheduleTime: minutesAgo(15), lastSuccessfulTime: minutesAgo(75) } },
      server: { metadata: { name: 'spot-monitor-chronos' }, spec: { suspend: false }, status: { lastScheduleTime: minutesAgo(20), lastSuccessfulTime: minutesAgo(80) } },
    };
    writeFileSync(join(fake(), 'fixture.json'), JSON.stringify(fixture(change)));
    const { code, out } = await verify();
    expect(code).toBe(1);
    expect(out).toContain('[FAIL] every Pod is on a general node, a serving Pod on a spot-monitor-gpu node, all in private subnets, the API Pods in two zones: a node of the pool spot-monitor-gpu is 130 min old (it goes after 60)');
    expect(out).toContain('[FAIL] the last run of the forecast job succeeded: the last run did not succeed: the last success is 75 min old');
    expect(out).toContain('[FAIL] the last run of the serving server ended well: the last run did not succeed: the last success is 80 min old');
  });

  // forecast --off: the CronJobs of the forecast job and of its server are suspended
  const switchedOff = () => {
    const base = fixture();
    return fixture({
      pods: { items: base.pods.items.filter((item) => item.metadata.name !== 'chronos-1') },
      instances: { Reservations: [{ Instances: [{ SubnetId: id('subnet', 3) }, { SubnetId: id('subnet', 4) }] }] },
      cronjob: { metadata: { name: 'spot-monitor-forecast' }, spec: { suspend: true }, status: { lastScheduleTime: minutesAgo(600), lastSuccessfulTime: minutesAgo(700) } },
      server: { metadata: { name: 'spot-monitor-chronos' }, spec: { suspend: true }, status: { lastScheduleTime: minutesAgo(605), lastSuccessfulTime: minutesAgo(594) } },
    });
  };

  it('leaves the checks of the forecast serving and job out, with one line, when the forecast is switched off', { timeout: 120_000 }, async () => {
    writeFileSync(join(fake(), 'fixture.json'), JSON.stringify(switchedOff()));
    const { code, out } = await verify();
    expect(code).toBe(1); // the app of this test does not answer: the other checks still fail
    expect(out.split('\n').filter((line) => line.includes('[SKIP]'))).toEqual([
      '- [SKIP] the checks of the forecast serving and job: the forecast is switched off (the CronJobs of the forecast job and of its server are suspended; scripts/deploy.sh forecast starts both)',
    ]);
    for (const name of ['the forecast of the first GPU type', 'the forecast screen shows the estimates', 'the last run of the forecast job', 'the last run of the serving server']) expect(out).not.toContain(name);
    // an explanation is still refused without a pass, and the Pods that run are still placed
    expect(out).toContain('[FAIL] an explanation is refused without a visitor pass, and from another site');
    expect(out).toContain('[PASS] every Pod is on a general node, a serving Pod on a spot-monitor-gpu node, all in private subnets, the API Pods in two zones: 3 Pods on 2 node(s) in 2 private subnet(s); API Pods in zone-a and zone-b; 0 serving Pod ready');
    expect(calls().filter((line) => line.startsWith('kubectl ')).length).toBe(4);
  });

  it('takes a forecast job that is suspended alone, and a cluster that does not answer about the server, for a forecast that is on', { timeout: 120_000 }, async () => {
    writeFileSync(join(fake(), 'fixture.json'), JSON.stringify(fixture({ cronjob: switchedOff().cronjob })));
    const half = await verify();
    expect(half.out).not.toContain('[SKIP]');
    expect(half.out).toContain('[FAIL] the last run of the forecast job succeeded: the last run did not succeed: the last success is 700 min old');
    const silent = switchedOff();
    delete silent.server; // the fake prints "undefined": not JSON
    writeFileSync(join(fake(), 'fixture.json'), JSON.stringify(silent));
    const unread = await verify();
    expect(unread.out).not.toContain('[SKIP]');
    expect(unread.out).toContain('[FAIL] the forecast of the first GPU type of the home Region has two horizons for every AZ');
    expect(unread.out).toContain('[FAIL] the last run of the serving server ended well');
  });
});
