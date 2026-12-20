// Runs scripts/verify-live.mjs against a deployment that does not exist: `aws` and `kubectl` are
// fakes first in PATH and the app's address does not resolve. What is tested is what must hold on
// the day the script first meets a real deployment: the temporary user never stays behind, no
// identifier reaches the output, the password is never an argument, kubectl always names the
// context, and the exit code tells the result.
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
const state = JSON.parse(fs.readFileSync(dir + '/state.json', 'utf8'));
const save = () => fs.writeFileSync(dir + '/state.json', JSON.stringify(state));
const out = (value) => process.stdout.write(JSON.stringify(value));
const arg = (name) => args[args.indexOf(name) + 1];
switch (args[0] + ' ' + args[1]) {
  case 'cloudformation describe-stacks': out({ Stacks: [{ Outputs: fixture.outputs[arg('--stack-name')] }] }); break;
  case 'cognito-idp admin-create-user': state.users.push(arg('--username')); save(); out({}); break;
  case 'cognito-idp admin-set-user-password':
    if (process.env.FAKE_FAIL === 'set-password') { process.stderr.write('An error occurred (InvalidPasswordException)'); process.exit(254); }
    fs.writeFileSync(dir + '/stdin.txt', fs.readFileSync(0, 'utf8'));
    break;
  case 'cognito-idp admin-delete-user': state.users = state.users.filter((name) => name !== arg('--username')); save(); break;
  case 'cognito-idp list-users': out({ Users: state.users.map((Username) => ({ Username })) }); break;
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
else { process.stderr.write('fake kubectl: no answer for ' + rest); process.exit(2); }
`;

const pod = (name, app, nodeName, phase = 'Running') => ({
  metadata: { name, labels: { 'app.kubernetes.io/name': app } },
  spec: { nodeName, nodeSelector: { 'karpenter.sh/nodepool': 'general' }, containers: [{ name: 'main', env: [{ name: 'TABLE_NAME', value: 't' }] }] },
  status: { phase },
});
const node = (name, zone, n) => ({
  metadata: { name, labels: { 'karpenter.sh/nodepool': 'general', 'topology.kubernetes.io/zone': zone } },
  spec: { providerID: `aws:///${zone}/${id('i', n)}` },
});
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
    instances: { Reservations: [{ Instances: [{ SubnetId: id('subnet', 3) }, { SubnetId: id('subnet', 4) }] }] },
    pods: { items: [pod('api-1', 'spot-monitor-api', 'n1'), pod('api-2', 'spot-monitor-api', 'n2'), pod('prices-1', 'spot-monitor-prices', 'n1', 'Succeeded')] },
    nodes: { items: [node('n1', 'zone-a', 1), node('n2', 'zone-b', 2)] },
    ...change,
  };
}

let work = '';
const fake = () => join(work, 'fake');
const calls = () => (existsSync(join(fake(), 'calls.log')) ? readFileSync(join(fake(), 'calls.log'), 'utf8').split('\n').filter(Boolean) : []);
const usersLeft = () => JSON.parse(readFileSync(join(fake(), 'state.json'), 'utf8')).users;
const envFile = (region) => `export AWS_REGION="${region}"\nexport CLUSTER_NAME="icn-eks-01"\nexport KUBE_CONTEXT="icn-eks-01"\nexport VPC_ID="${id('vpc', 1)}"\nexport VPC_ORIGIN_SG_ID="${ORIGIN_GROUP}"\n`;

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'spot-monitor-verify-'));
  for (const folder of ['scripts', 'bin', 'fake', 'infra', join('packages', 'shared', 'src', 'config'), join('packages', 'api', 'dist', 'plugins')]) mkdirSync(join(work, folder), { recursive: true });
  for (const file of ['verify-live.mjs', 'verify-lib.mjs']) cpSync(join(root, 'scripts', file), join(work, 'scripts', file));
  cpSync(join(root, 'packages', 'shared', 'src', 'config', 'regions.json'), join(work, 'packages', 'shared', 'src', 'config', 'regions.json'));
  writeFileSync(join(work, 'packages', 'api', 'dist', 'plugins', 'headers.js'), "export const SECURITY_HEADERS = { 'content-security-policy': \"default-src 'self'\" };\n");
  symlinkSync(join(root, 'node_modules'), join(work, 'node_modules')); // for @playwright/test
  writeFileSync(join(work, 'infra', 'env.local.sh'), envFile(HOME_REGION));
  for (const [name, text] of [['aws', FAKE_AWS], ['kubectl', FAKE_KUBECTL]]) {
    writeFileSync(join(work, 'bin', name), text);
    chmodSync(join(work, 'bin', name), 0o755);
  }
  writeFileSync(join(fake(), 'state.json'), '{"users":[]}');
  writeFileSync(join(fake(), 'fixture.json'), JSON.stringify(fixture()));
});
afterEach(() => rmSync(work, { recursive: true, force: true }));

function verify(extra = {}) {
  return new Promise((done) => {
    const env = { ...process.env, PATH: `${join(work, 'bin')}:${process.env.PATH}`, FAKE_DIR: fake(), ...extra };
    const child = spawn(process.execPath, [join(work, 'scripts', 'verify-live.mjs')], { env });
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

  it('fails the checks of an app that does not answer, still checks the ALB and the Pods, and leaves no user and no identifier behind', { timeout: 120_000 }, async () => {
    const { code, out } = await verify();
    expect(code).toBe(1);
    expect(out).toContain(`[FAIL] without a login the snapshot of ${HOME_REGION} is refused`);
    expect(out).toContain('[FAIL] a temporary user signs in on the Cognito page');
    expect(out).toContain(`[FAIL] the snapshot of ${HOME_REGION}`);
    expect(out).toContain('[PASS] the ALB is internal and lets in only the CloudFront VPC origins on port 80: internal, 1 inbound rule over 2 security group(s): tcp 80 from the VPC origin group; 2 private subnets');
    expect(out).toContain('[PASS] every Pod is on a general node in a private subnet, the API Pods in two zones: 3 Pods on 2 node(s) in 2 private subnet(s); API Pods in zone-a and zone-b');
    expect(out).toContain('[PASS] no Pod carries injected instrumentation: 3 Pods with one container each and no init container');
    expect(out).toContain('[PASS] no temporary user is left in the user pool: 1 created and deleted');
    expect(out).toMatch(/Result: \d+ check\(s\) failed\./);

    // the user of the run is gone, and its password travelled on standard input only
    const log = calls();
    const created = /"admin-create-user".*"--username","(spot-monitor-e2e-[0-9a-f]{6})"/.exec(log.join('\n'))?.[1];
    expect(created).toBeTruthy();
    expect(log.some((line) => line.includes('"admin-delete-user"') && line.includes(`"${created}"`))).toBe(true);
    expect(usersLeft()).toEqual([]);
    const password = readFileSync(join(fake(), 'stdin.txt'), 'utf8');
    expect(password.length).toBeGreaterThan(20);
    expect(log.join('\n')).not.toContain(password);
    expect(log.some((line) => line.includes('"admin-set-user-password"') && line.includes('"file:///dev/stdin"'))).toBe(true);

    // nothing that identifies the environment is printed
    for (const secret of [ADDRESS, LOGIN, POOL, ALB_DNS, password, 'sg-0', 'subnet-0', 'vpc-0', 'i-0']) expect(out, secret).not.toContain(secret);
    // and no colour code of a tool it calls
    expect(out).not.toContain('\u001b[');

    // kubectl names the context every time
    const kubectl = log.filter((line) => line.startsWith('kubectl '));
    expect(kubectl.length).toBe(2);
    for (const line of kubectl) expect(line.startsWith('kubectl ["--context","icn-eks-01",')).toBe(true);
  });

  it('deletes the user when its password could not be set', { timeout: 120_000 }, async () => {
    const { code, out } = await verify({ FAKE_FAIL: 'set-password' });
    expect(code).toBe(1);
    expect(out).toContain('[FAIL] a temporary user signs in on the Cognito page: aws cognito-idp admin-set-user-password: An error occurred (InvalidPasswordException)');
    expect(calls().some((line) => line.includes('"admin-delete-user"'))).toBe(true);
    expect(usersLeft()).toEqual([]);
    expect(out).toContain('[PASS] no temporary user is left in the user pool: 1 created and deleted');
  });

  it('reports a second way into the ALB and a subnet with a route to an internet gateway', { timeout: 120_000 }, async () => {
    const open = { RouteTables: [{ Routes: [{ GatewayId: 'local' }, { GatewayId: 'igw-1', DestinationCidrBlock: '0.0.0.0/0' }] }] };
    writeFileSync(join(fake(), 'fixture.json'), JSON.stringify(fixture({ rules: { SecurityGroupRules: [inbound(ORIGIN_GROUP), inbound(id('sg', 5))] }, routes: open })));
    const { code, out } = await verify();
    expect(code).toBe(1);
    expect(out).toContain('[FAIL] the ALB is internal and lets in only the CloudFront VPC origins on port 80: 2 inbound rules (want 1)');
    expect(out).toContain('[FAIL] every Pod is on a general node in a private subnet, the API Pods in two zones: 2 node subnet(s) have a route to an internet gateway');
  });
});
