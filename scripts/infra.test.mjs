// What the deployment scripts and the cluster rules rely on in the image, the two CloudFormation
// templates and the Kubernetes manifests: names of parameters, outputs and substitution variables,
// the permissions of each role, and the settings every Pod template must carry.
import { existsSync, readFileSync } from 'node:fs';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse, parseAllDocuments } from 'yaml';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => (existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : '');
/** A template as plain data: a short tag such as !Ref or !Sub gives the value it is written with. */
const cfn = (path) => parse(read(path), { logLevel: 'error' }) ?? {};
const sorted = (list) => [...list].sort();
const list = (value) => (Array.isArray(value) ? value : value == null ? [] : [value]);

const HAIKU = 'global.anthropic.claude-haiku-5-5';
const SONNET = 'global.anthropic.claude-sonnet-5-5';

describe('Dockerfile', () => {
  const text = read('Dockerfile');
  const lines = text.split('\n');
  const run = lines.slice(lines.findLastIndex((line) => line.startsWith('FROM ')));

  it('builds in two stages from a Node 24 base pinned by its digest', () => {
    expect(text).toMatch(/^ARG NODE=public\.ecr\.aws\/docker\/library\/node:24-bookworm-slim@sha256:[0-9a-f]{64}$/m);
    expect(lines.filter((line) => line.startsWith('FROM '))).toEqual(['FROM ${NODE} AS build', 'FROM ${NODE}']);
  });

  it('runs the API server as user 65532 on port 8080, in production mode', () => {
    expect(run.filter((line) => line.startsWith('USER '))).toEqual(['USER 65532:65532']);
    expect(run).toContain('EXPOSE 8080');
    expect(run).toContain('CMD ["node", "packages/api/dist/server.js"]');
    expect(run.join('\n')).toMatch(/^ENV .*\bNODE_ENV=production\b/m);
    expect(run.join('\n')).toMatch(/^ENV .*\bPORT=8080\b/m);
  });

  it('holds the built packages, the browser files and the Bedrock check, with production dependencies only', () => {
    const stage = run.join('\n');
    expect(stage).toMatch(/npm ci [^\n]*--omit=dev/);
    for (const pkg of ['shared', 'store', 'collector', 'api']) expect(stage, pkg).toContain(`COPY --from=build /app/packages/${pkg}/dist`);
    expect(stage).toContain('COPY --from=build /app/packages/web/dist');
    expect(stage).toMatch(/^COPY scripts\/bedrock-check\.mjs /m);
    // sources and tests stay in the build stage
    expect(stage).not.toMatch(/^COPY packages \.?\/?packages/m);
  });
});

/** The statements of every inline policy of a role, each with its actions and resources as lists. */
function statements(role) {
  return list(role?.Properties?.Policies)
    .flatMap((policy) => list(policy.PolicyDocument?.Statement))
    .map((statement) => ({ effect: statement.Effect, actions: list(statement.Action), resources: list(statement.Resource) }));
}
const actionsOf = (role, service) => sorted(statements(role).flatMap((s) => s.actions).filter((action) => action.startsWith(`${service}:`)));
const resourcesOf = (role, service) => statements(role).filter((s) => s.actions.some((action) => action.startsWith(`${service}:`))).flatMap((s) => s.resources);

describe('infra/core.yaml', () => {
  const template = cfn('infra/core.yaml');
  const resources = template.Resources ?? {};
  const ofType = (type) => Object.entries(resources).filter(([, resource]) => resource.Type === type);
  const roleOf = (serviceAccount) =>
    ofType('AWS::IAM::Role')
      .map(([, role]) => role)
      .find((role) => JSON.stringify(role.Properties.AssumeRolePolicyDocument).includes(`"aws:RequestTag/kubernetes-service-account":"${serviceAccount}"`));
  const api = roleOf('spot-monitor-api');
  const collector = roleOf('spot-monitor-collector');

  it('takes the parameters and gives the outputs the deployment scripts read', () => {
    expect(sorted(Object.keys(template.Parameters ?? {}))).toEqual(['ClusterName', 'ClusterSecurityGroupId', 'PublicBaseUrl', 'VpcId', 'VpcOriginSecurityGroupId']);
    expect(template.Parameters.PublicBaseUrl.Default).toBe('https://pending.invalid');
    expect(sorted(Object.keys(template.Outputs ?? {}))).toEqual([
      'AlbSecurityGroupId',
      'BucketName',
      'CognitoDomain',
      'CookieKeySecretArn',
      'OriginVerifySecretArn',
      'RepositoryUri',
      'TableName',
      'UserPoolClientId',
      'UserPoolId',
    ]);
  });

  it('makes one table with pk and sk string keys, on-demand billing and the ttl attribute', () => {
    const tables = ofType('AWS::DynamoDB::Table');
    expect(tables).toHaveLength(1);
    const table = tables[0][1].Properties;
    expect(table.BillingMode).toBe('PAY_PER_REQUEST');
    expect(table.AttributeDefinitions).toEqual([
      { AttributeName: 'pk', AttributeType: 'S' },
      { AttributeName: 'sk', AttributeType: 'S' },
    ]);
    expect(table.KeySchema).toEqual([
      { AttributeName: 'pk', KeyType: 'HASH' },
      { AttributeName: 'sk', KeyType: 'RANGE' },
    ]);
    expect(table.TimeToLiveSpecification).toEqual({ AttributeName: 'ttl', Enabled: true });
  });

  it('keeps the one bucket private, encrypted and reachable over TLS only', () => {
    const buckets = ofType('AWS::S3::Bucket');
    expect(buckets).toHaveLength(1);
    const bucket = buckets[0][1].Properties;
    expect(bucket.PublicAccessBlockConfiguration).toEqual({ BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true });
    expect(JSON.stringify(bucket.BucketEncryption)).toContain('AES256');
    const policy = JSON.stringify(ofType('AWS::S3::BucketPolicy').map(([, resource]) => resource.Properties.PolicyDocument));
    expect(policy).toContain('"aws:SecureTransport":"false"');
    expect(policy).toContain('"Effect":"Deny"');
  });

  it('gives the API role the table, the bucket for reading, the cookie key and both models, and nothing else', () => {
    expect(api, 'a role for the service account spot-monitor-api').toBeDefined();
    expect(actionsOf(api, 'dynamodb')).toEqual(['dynamodb:DeleteItem', 'dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:Query', 'dynamodb:UpdateItem']);
    // ListBucket makes a key that does not exist answer 404, which the store reads as "missing"; without it S3 answers 403
    expect(actionsOf(api, 's3')).toEqual(['s3:GetObject', 's3:ListBucket']);
    expect(actionsOf(api, 'secretsmanager')).toEqual(['secretsmanager:GetSecretValue']);
    expect(resourcesOf(api, 'secretsmanager')).toEqual(['CookieKeySecret']);
    expect(actionsOf(api, 'bedrock')).toEqual(['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream']);
    const models = resourcesOf(api, 'bedrock');
    expect(models).toHaveLength(6);
    expect(models.filter((arn) => arn.endsWith(`inference-profile/${HAIKU}`))).toHaveLength(1);
    expect(models.filter((arn) => arn.endsWith(`inference-profile/${SONNET}`))).toHaveLength(1);
    expect(models.filter((arn) => arn.includes('foundation-model/anthropic.claude-haiku-5-5'))).toHaveLength(2);
    expect(models.filter((arn) => arn.includes('foundation-model/anthropic.claude-sonnet-5-5'))).toHaveLength(2);
    const all = statements(api);
    expect(sorted(new Set(all.flatMap((s) => s.actions).map((action) => action.split(':')[0])))).toEqual(['bedrock', 'dynamodb', 's3', 'secretsmanager']);
    expect(all.every((s) => s.effect === 'Allow' && !s.resources.includes('*') && s.actions.every((action) => !action.includes('*')))).toBe(true);
  });

  it('gives the collector role the EC2 and pricing reads, the table and bucket for writing, and Sonnet only', () => {
    expect(collector, 'a role for the service account spot-monitor-collector').toBeDefined();
    expect(actionsOf(collector, 'ec2')).toEqual([
      'ec2:DescribeAvailabilityZones',
      'ec2:DescribeInstanceTypeOfferings',
      'ec2:DescribeInstanceTypes',
      'ec2:DescribeSpotPriceHistory',
      'ec2:GetSpotPlacementScores',
    ]);
    expect(actionsOf(collector, 'pricing')).toEqual(['pricing:GetProducts']);
    expect(actionsOf(collector, 'dynamodb')).toEqual(['dynamodb:BatchWriteItem', 'dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:Query', 'dynamodb:UpdateItem']);
    expect(actionsOf(collector, 's3')).toEqual(['s3:GetObject', 's3:ListBucket', 's3:PutObject']);
    expect(actionsOf(collector, 'bedrock')).toEqual(['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream']);
    const models = resourcesOf(collector, 'bedrock');
    expect(models).toHaveLength(3);
    expect(models.every((arn) => arn.includes('claude-sonnet-5-5'))).toBe(true);
    const all = statements(collector);
    expect(sorted(new Set(all.flatMap((s) => s.actions).map((action) => action.split(':')[0])))).toEqual(['bedrock', 'dynamodb', 'ec2', 'pricing', 's3']);
    expect(all.every((s) => s.actions.every((action) => !action.includes('*')))).toBe(true);
    // only the read calls that have no resource to name are allowed on every resource
    const onAll = all.filter((s) => s.resources.includes('*')).flatMap((s) => s.actions);
    expect(onAll.every((action) => action.startsWith('ec2:') || action === 'pricing:GetProducts')).toBe(true);
  });

  it('ties each role to its service account of the spot-monitor namespace in the named cluster', () => {
    const associations = ofType('AWS::EKS::PodIdentityAssociation').map(([, resource]) => resource.Properties);
    expect(sorted(associations.map((a) => `${a.Namespace}/${a.ServiceAccount}`))).toEqual(['spot-monitor/spot-monitor-api', 'spot-monitor/spot-monitor-collector']);
    for (const association of associations) {
      expect(association.ClusterName).toBe('ClusterName');
      const [name] = String(association.RoleArn).split('.');
      const trust = JSON.stringify(resources[name]?.Properties.AssumeRolePolicyDocument);
      expect(trust, name).toContain('pods.eks.amazonaws.com');
      expect(trust, name).toContain('"aws:RequestTag/kubernetes-namespace":"spot-monitor"');
      expect(trust, name).toContain(`"aws:RequestTag/kubernetes-service-account":"${association.ServiceAccount}"`);
      expect(trust, name).toContain('cluster/${ClusterName}');
    }
  });

  it('sets up sign-in without sign-up: users made by an administrator, 8 characters or more, the code flow and no client secret', () => {
    const pool = ofType('AWS::Cognito::UserPool')[0]?.[1].Properties;
    expect(pool?.AdminCreateUserConfig).toEqual({ AllowAdminCreateUserOnly: true });
    expect(pool?.Policies.PasswordPolicy.MinimumLength).toBe(8);
    const client = ofType('AWS::Cognito::UserPoolClient')[0]?.[1].Properties;
    expect(client?.GenerateSecret).toBe(false);
    expect(client?.AllowedOAuthFlows).toEqual(['code']);
    // the scopes the server asks for at /auth/login
    expect(sorted(client?.AllowedOAuthScopes ?? [])).toEqual(['email', 'openid', 'profile']);
    expect(client?.CallbackURLs).toEqual(['${PublicBaseUrl}/auth/callback']);
    expect(client?.LogoutURLs).toEqual(['${PublicBaseUrl}/']);
    expect(ofType('AWS::Cognito::UserPoolDomain')).toHaveLength(1);
  });

  it('lets only the CloudFront VPC origin group reach the ALB group, on port 80', () => {
    const groups = ofType('AWS::EC2::SecurityGroup');
    expect(groups).toHaveLength(1);
    const group = groups[0][1].Properties;
    expect(group.SecurityGroupIngress).toHaveLength(1);
    expect(group.SecurityGroupIngress[0]).toMatchObject({ IpProtocol: 'tcp', FromPort: 80, ToPort: 80, SourceSecurityGroupId: 'VpcOriginSecurityGroupId' });
    expect(JSON.stringify(group)).not.toMatch(/CidrIp/);
    expect(group.SecurityGroupEgress).toHaveLength(1);
    expect(group.SecurityGroupEgress[0]).toMatchObject({ FromPort: 8080, ToPort: 8080, DestinationSecurityGroupId: 'ClusterSecurityGroupId' });
    expect(ofType('AWS::EC2::SecurityGroupIngress')).toHaveLength(0);
  });

  it('generates the origin-verify value and the cookie key, and writes neither into the template', () => {
    const secrets = ofType('AWS::SecretsManager::Secret').map(([, resource]) => resource.Properties);
    expect(sorted(secrets.map((secret) => secret.Name))).toEqual(['spot-monitor/cookie-key', 'spot-monitor/origin-verify']);
    for (const secret of secrets) {
      expect(secret.GenerateSecretString.PasswordLength).toBeGreaterThanOrEqual(48);
      expect(secret.SecretString).toBeUndefined();
    }
  });
});

describe('infra/edge.yaml', () => {
  const template = cfn('infra/edge.yaml');
  const config = template.Resources?.Distribution?.Properties.DistributionConfig;

  it('has the parameters and outputs of the pattern project', () => {
    expect(sorted(Object.keys(template.Parameters ?? {}))).toEqual(['AlbArn', 'AlbDnsName', 'OriginVerifySecretArn', 'OriginVerifyVersion']);
    expect(sorted(Object.keys(template.Outputs ?? {}))).toEqual(['DistributionDomainName', 'DistributionId']);
  });

  it('reaches the ALB through a VPC origin over HTTP, waits 60 seconds for an answer and sends the origin-verify value', () => {
    const origin = template.Resources?.VpcOrigin?.Properties.VpcOriginEndpointConfig;
    expect(origin).toMatchObject({ Arn: 'AlbArn', HTTPPort: 80, OriginProtocolPolicy: 'http-only' });
    expect(config?.Origins).toHaveLength(1);
    expect(config.Origins[0].VpcOriginConfig).toMatchObject({ VpcOriginId: 'VpcOrigin.Id', OriginReadTimeout: 60 });
    const header = config.Origins[0].OriginCustomHeaders[0];
    expect(header.HeaderName).toBe('X-Origin-Verify');
    // read from the secret when the stack is deployed, never written here
    expect(header.HeaderValue).toBe('{{resolve:secretsmanager:${OriginVerifySecretArn}:SecretString:::${OriginVerifyVersion}}}');
  });

  it('never caches the default path and caches /assets/* and /icons/*', () => {
    const disabled = '4135ea2d-6df8-44a3-9df3-4b5a84be39ad';
    const optimized = '658327ea-f89d-4fab-a63d-7e88639e58f6';
    expect(config?.DefaultCacheBehavior).toMatchObject({ CachePolicyId: disabled, ViewerProtocolPolicy: 'redirect-to-https', Compress: false });
    expect(config.CacheBehaviors.map((behavior) => [behavior.PathPattern, behavior.CachePolicyId, behavior.ViewerProtocolPolicy])).toEqual([
      ['/assets/*', optimized, 'redirect-to-https'],
      ['/icons/*', optimized, 'redirect-to-https'],
    ]);
  });
});

const VARIABLES = [
  'ALB_BACKEND_SG_ID',
  'ALB_SG_ID',
  'ALB_SUBNET_IDS',
  'BUCKET_NAME',
  'COGNITO_CLIENT_ID',
  'COGNITO_DOMAIN',
  'COGNITO_USER_POOL_ID',
  'COOKIE_KEY_SECRET_ID',
  'IMAGE',
  'ORIGIN_VERIFY_VALUES',
  'PRICES_SUSPEND',
  'PUBLIC_BASE_URL',
  'TABLE_NAME',
];
const FILES = ['namespace', 'api', 'ingress', 'cronjobs', 'backfill-job'];
const VALUES = { ORIGIN_VERIFY_VALUES: '"value-1","value-2"', PRICES_SUSPEND: 'true', PUBLIC_BASE_URL: 'https://app.example' };

/** The objects of a manifest file after the deploy script's substitution, with test values. */
function manifest(name, values = {}) {
  const filled = read(`infra/k8s/${name}.yaml`).replace(/\$\{([A-Z_]+)\}/g, (_, variable) => values[variable] ?? VALUES[variable] ?? `${variable.toLowerCase()}-value`);
  return parseAllDocuments(filled)
    .map((doc) => doc.toJS())
    .filter((object) => object != null);
}
const everything = () => FILES.flatMap((name) => manifest(name));
/** Every Pod template with the name of the object it belongs to. */
function podTemplates(objects) {
  return objects.flatMap((object) => {
    if (object.kind === 'Deployment' || object.kind === 'Job') return [{ owner: `${object.kind}/${object.metadata.name}`, template: object.spec.template }];
    if (object.kind === 'CronJob') return [{ owner: `CronJob/${object.metadata.name}`, template: object.spec.jobTemplate.spec.template }];
    return [];
  });
}

describe('infra/k8s', () => {
  it('uses exactly the substitution variables the deploy script fills', () => {
    const used = new Set(FILES.flatMap((name) => [...read(`infra/k8s/${name}.yaml`).matchAll(/\$\{([A-Z_]+)\}/g)].map((match) => match[1])));
    expect(sorted(used)).toEqual(VARIABLES);
  });

  it('holds the objects the plan lists, file by file', () => {
    const names = (file) => manifest(file).map((object) => `${object.kind}/${object.metadata.name}`);
    expect(names('namespace')).toEqual(['Namespace/spot-monitor', 'ServiceAccount/spot-monitor-api', 'ServiceAccount/spot-monitor-collector']);
    expect(names('api')).toEqual(['Deployment/spot-monitor-api', 'Service/spot-monitor-api', 'PodDisruptionBudget/spot-monitor-api']);
    expect(names('ingress')).toEqual(['Ingress/spot-monitor-api']);
    expect(names('cronjobs')).toEqual(['CronJob/spot-monitor-prices', 'CronJob/spot-monitor-scores', 'CronJob/spot-monitor-advisor', 'CronJob/spot-monitor-catalog', 'CronJob/spot-monitor-models']);
    expect(names('backfill-job')).toEqual(['Job/spot-monitor-backfill']);
  });

  it('keeps every object in the spot-monitor namespace', () => {
    const objects = everything();
    expect(objects).toHaveLength(13);
    for (const object of objects) {
      if (object.kind === 'Namespace') continue;
      expect(object.metadata.namespace, `${object.kind}/${object.metadata.name}`).toBe('spot-monitor');
    }
  });

  it('gives every Pod template the general node pool, the injection opt-outs, a non-root user and a read-only root with /tmp', () => {
    const templates = podTemplates(everything());
    expect(templates).toHaveLength(7);
    for (const { owner, template } of templates) {
      const spec = template.spec;
      expect(spec.nodeSelector?.['karpenter.sh/nodepool'], owner).toBe('general');
      const annotations = template.metadata?.annotations ?? {};
      for (const language of ['python', 'java', 'nodejs', 'dotnet']) expect(annotations[`instrumentation.opentelemetry.io/inject-${language}`], `${owner} ${language}`).toBe('false');
      expect(annotations['sidecar.istio.io/inject'], owner).toBe('false');
      expect(spec.securityContext, owner).toMatchObject({ runAsNonRoot: true, runAsUser: 65532, runAsGroup: 65532, seccompProfile: { type: 'RuntimeDefault' } });
      expect(spec.containers, owner).toHaveLength(1);
      const container = spec.containers[0];
      expect(container.image, owner).toBe('image-value');
      expect(container.securityContext, owner).toEqual({ allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ['ALL'] } });
      const tmp = container.volumeMounts?.find((mount) => mount.mountPath === '/tmp');
      expect(tmp, `${owner} /tmp`).toBeDefined();
      expect(spec.volumes.find((volume) => volume.name === tmp.name)?.emptyDir, `${owner} /tmp volume`).toBeDefined();
      expect(container.resources?.requests?.cpu, owner).toBeDefined();
      expect(container.resources?.requests?.memory, owner).toBeDefined();
      expect(container.resources?.limits?.memory, owner).toBeDefined();
      // no Pod takes a host port, the host network or more rights
      expect(spec.hostNetwork, owner).toBeUndefined();
    }
  });

  it('runs two API Pods in different zones with the health probes and the sizes of the plan', () => {
    const [deployment, service, budget] = manifest('api');
    expect(deployment.spec.replicas).toBe(2);
    const spec = deployment.spec.template.spec;
    expect(spec.serviceAccountName).toBe('spot-monitor-api');
    expect(spec.topologySpreadConstraints).toHaveLength(1);
    expect(spec.topologySpreadConstraints[0]).toMatchObject({ maxSkew: 1, topologyKey: 'topology.kubernetes.io/zone', whenUnsatisfiable: 'DoNotSchedule' });
    expect(spec.topologySpreadConstraints[0].labelSelector.matchLabels).toEqual(deployment.spec.selector.matchLabels);
    const container = spec.containers[0];
    expect(container.resources).toEqual({ requests: { cpu: '100m', memory: '256Mi' }, limits: { cpu: '500m', memory: '512Mi' } });
    expect(container.ports).toEqual([{ name: 'http', containerPort: 8080 }]);
    for (const probe of ['startupProbe', 'readinessProbe', 'livenessProbe']) expect(container[probe]?.httpGet, probe).toEqual({ path: '/healthz', port: 'http' });
    const env = Object.fromEntries(container.env.map((entry) => [entry.name, entry.value]));
    expect(env).toEqual({
      TABLE_NAME: 'table_name-value',
      BUCKET_NAME: 'bucket_name-value',
      COGNITO_DOMAIN: 'cognito_domain-value',
      COGNITO_CLIENT_ID: 'cognito_client_id-value',
      COGNITO_USER_POOL_ID: 'cognito_user_pool_id-value',
      COOKIE_KEY_SECRET_ID: 'cookie_key_secret_id-value',
      PUBLIC_BASE_URL: 'https://app.example',
      // anyone reads the site; 'login' with the values above brings the sign-in back
      ACCESS: 'public',
      // the chat: the limits a visitor, an address and a day have, and the pair the measurement chose
      CHAT_PER_VISITOR: '30',
      CHAT_PER_ADDRESS: '90',
      CHAT_PER_DAY: '2000',
      CHAT_EFFORT: 'medium',
      CHAT_THINKING: 'disabled',
      // the switch of the chat: "1" as shipped, "0" is the rollback
      CHAT_ENABLED: expect.stringMatching(/^[01]$/),
    });
    // the scripted model is for a local run: no manifest names it
    for (const name of readdirSync(join(root, 'infra', 'k8s'))) expect(readFileSync(join(root, 'infra', 'k8s', name), 'utf8'), name).not.toContain('CHAT_FAKE_MODEL');
    // a Pod that is told to stop keeps answering while the ALB takes it out
    expect(container.lifecycle.preStop.sleep.seconds).toBeLessThan(spec.terminationGracePeriodSeconds);
    expect(deployment.spec.strategy.rollingUpdate).toEqual({ maxUnavailable: 0, maxSurge: 1 });
    expect(service.spec).toMatchObject({ type: 'ClusterIP', selector: deployment.spec.selector.matchLabels, ports: [{ name: 'http', port: 80, targetPort: 'http' }] });
    expect(budget.spec).toEqual({ minAvailable: 1, selector: { matchLabels: deployment.spec.selector.matchLabels } });
  });

  it('schedules the five collection jobs as the plan says, one run at a time and without retries', () => {
    const expected = {
      'spot-monitor-prices': ['*/10 * * * *', 540, 'prices'],
      'spot-monitor-scores': ['5,35 * * * *', 1500, 'scores'],
      'spot-monitor-advisor': ['15 */6 * * *', 300, 'advisor'],
      'spot-monitor-catalog': ['40 3 * * *', 900, 'catalog'],
      // after the instance catalog of the day
      'spot-monitor-models': ['50 3 * * *', 600, 'models'],
    };
    const jobs = manifest('cronjobs');
    expect(jobs).toHaveLength(5);
    for (const job of jobs) {
      const [schedule, deadline, name] = expected[job.metadata.name];
      expect(job.spec.schedule, name).toBe(schedule);
      expect(job.spec.concurrencyPolicy, name).toBe('Forbid');
      expect(job.spec.successfulJobsHistoryLimit, name).toBe(1);
      expect(job.spec.failedJobsHistoryLimit, name).toBe(3);
      expect(job.spec.jobTemplate.spec.backoffLimit, name).toBe(0);
      expect(job.spec.jobTemplate.spec.activeDeadlineSeconds, name).toBe(deadline);
      const spec = job.spec.jobTemplate.spec.template.spec;
      expect(spec.restartPolicy, name).toBe('Never');
      expect(spec.serviceAccountName, name).toBe('spot-monitor-collector');
      expect(spec.containers[0].command, name).toEqual(['node', 'packages/collector/dist/cli.js', name]);
      expect(Object.fromEntries(spec.containers[0].env.map((entry) => [entry.name, entry.value])), name).toEqual({ TABLE_NAME: 'table_name-value', BUCKET_NAME: 'bucket_name-value' });
    }
  });

  it('holds only the prices job back, and only while the deploy script says so', () => {
    const suspended = (value) => Object.fromEntries(manifest('cronjobs', { PRICES_SUSPEND: value }).map((job) => [job.metadata.name, job.spec.suspend ?? false]));
    expect(suspended('true')).toEqual({ 'spot-monitor-prices': true, 'spot-monitor-scores': false, 'spot-monitor-advisor': false, 'spot-monitor-catalog': false, 'spot-monitor-models': false });
    expect(suspended('false')).toEqual({ 'spot-monitor-prices': false, 'spot-monitor-scores': false, 'spot-monitor-advisor': false, 'spot-monitor-catalog': false, 'spot-monitor-models': false });
  });

  it('runs the first load of the price history with room to finish and to start again', () => {
    const [job] = manifest('backfill-job');
    expect(job.spec.activeDeadlineSeconds).toBe(7200);
    expect(job.spec.backoffLimit).toBe(3);
    const spec = job.spec.template.spec;
    expect(spec.restartPolicy).toBe('Never');
    expect(spec.serviceAccountName).toBe('spot-monitor-collector');
    const container = spec.containers[0];
    expect(container.command).toEqual(['node', 'packages/collector/dist/cli.js', 'backfill']);
    expect(container.resources.requests).toEqual({ cpu: '250m', memory: '512Mi' });
    expect(container.resources.limits.memory).toBe('1Gi');
    expect(container.env.find((entry) => entry.name === 'NODE_OPTIONS')?.value).toBe('--max-old-space-size=768');
  });

  it('makes an internal ALB that answers 403 unless the request carries the origin-verify value', () => {
    const [ingress] = manifest('ingress');
    const annotations = ingress.metadata.annotations;
    const of = (name) => annotations[`alb.ingress.kubernetes.io/${name}`];
    expect(ingress.spec.ingressClassName).toBe('alb');
    expect(of('scheme')).toBe('internal');
    expect(of('target-type')).toBe('ip');
    expect(JSON.parse(of('listen-ports'))).toEqual([{ HTTP: 80 }]);
    expect(of('subnets')).toBe('alb_subnet_ids-value');
    expect(of('security-groups')).toBe('alb_sg_id-value,alb_backend_sg_id-value');
    // the controller adds no rule to any group
    expect(of('manage-backend-security-group-rules')).toBe('false');
    expect(of('healthcheck-path')).toBe('/healthz');
    expect(of('load-balancer-attributes').split(',')).toContain('idle_timeout.timeout_seconds=120');
    const rule = ingress.spec.rules[0].http.paths[0];
    expect(rule.backend.service).toEqual({ name: 'spot-monitor-api', port: { name: 'http' } });
    expect(JSON.parse(of(`conditions.${rule.backend.service.name}`))).toEqual([
      { field: 'http-header', httpHeaderConfig: { httpHeaderName: 'X-Origin-Verify', values: ['value-1', 'value-2'] } },
    ]);
    const fallback = ingress.spec.defaultBackend.service;
    expect(fallback.port).toEqual({ name: 'use-annotation' });
    expect(JSON.parse(of(`actions.${fallback.name}`))).toMatchObject({ type: 'fixed-response', fixedResponseConfig: { statusCode: '403' } });
  });
});

describe('infra/env.example.sh', () => {
  const exports = [...read('infra/env.example.sh').matchAll(/^export ([A-Z_]+)="([^"]*)"/gm)].map((match) => [match[1], match[2]]);

  it('names every value the deployment scripts read from the local env file', () => {
    expect(sorted(exports.map(([name]) => name))).toEqual(['ALB_BACKEND_SG_ID', 'ALB_SUBNET_IDS', 'AWS_REGION', 'CLUSTER_NAME', 'CLUSTER_SG_ID', 'KUBE_CONTEXT', 'VPC_ID', 'VPC_ORIGIN_SG_ID']);
  });

  it('holds no identifier of the environment', () => {
    expect(exports.length).toBeGreaterThan(0);
    for (const [name, value] of exports) {
      if (name === 'CLUSTER_NAME' || name === 'KUBE_CONTEXT') expect(value, name).toBe('icn-eks-01');
      else expect(value, name).toBe('');
    }
  });
});

describe('scripts/deploy.sh', () => {
  const text = read('scripts/deploy.sh');
  const names = (pattern) => sorted(new Set([...text.matchAll(pattern)].map((match) => match[1])));
  const variables = (path) => [...read(path).matchAll(/\$\{([A-Z_]+)\}/g)].map((match) => match[1]);

  it('fills exactly the variables the manifests take', () => {
    const filled = /^MANIFEST_VARS='([^']+)'$/m.exec(text)?.[1] ?? '';
    const files = /^MANIFEST_FILES="([^"]+)"$/m.exec(text)?.[1].split(' ') ?? [];
    expect(sorted(files)).toEqual(['api.yaml', 'cronjobs.yaml', 'ingress.yaml', 'namespace.yaml']);
    const taken = [...files, 'backfill-job.yaml'].flatMap((file) => variables(`infra/k8s/${file}`));
    expect(sorted(new Set(variables('scripts/deploy.sh').filter((name) => filled.includes(`\${${name}}`))))).toEqual(sorted(new Set(taken)));
    expect(filled.split(' ').length).toBe(new Set(taken).size);
  });

  it('reads only outputs the templates have and passes only parameters they take', () => {
    const core = cfn('infra/core.yaml');
    const edge = cfn('infra/edge.yaml');
    const coreOutputs = names(/(?:json_output "\$core"|stack_output "\$CORE_STACK") ([A-Za-z]+)/g);
    const required = /for key in ([A-Za-z ]+); do/.exec(text)?.[1].split(' ') ?? [];
    expect(coreOutputs.length).toBeGreaterThan(5);
    expect(required.length).toBeGreaterThan(5);
    for (const name of [...coreOutputs, ...required]) expect(Object.keys(core.Outputs), name).toContain(name);
    const edgeOutputs = names(/stack_output "\$EDGE_STACK" ([A-Za-z]+)/g);
    expect(edgeOutputs).toEqual(['DistributionDomainName']);
    for (const name of edgeOutputs) expect(Object.keys(edge.Outputs), name).toContain(name);
    const passed = names(/"([A-Z][A-Za-z]+)=[^"]*"/g);
    expect(passed).toEqual(sorted([...Object.keys(edge.Parameters), ...Object.keys(core.Parameters)]));
  });

  it('asks for the price state under the key the store writes it to', () => {
    expect(read('packages/store/src/keys.ts')).toContain('`state/prices/${region}.json.gz`');
    expect(text).toContain('state/prices/$HOME_REGION.json.gz');
  });
});

describe('scripts/verify-live.mjs', () => {
  const text = read('scripts/verify-live.mjs');
  const constant = (name) => new RegExp(`^const ${name} = '([^']+)';`, 'm').exec(text)?.[1];
  const shell = (path, name) => new RegExp(`^${name}="([^"]+)"`, 'm').exec(read(path))?.[1];

  it('names the stack, the namespace, the ALB and the node pool as the deployment scripts do', () => {
    for (const name of ['EDGE_STACK', 'NAMESPACE', 'ALB_NAME', 'API_NAME']) {
      expect(constant(name), name).toBeTruthy();
      expect(constant(name), name).toBe(shell('scripts/deploy.sh', name));
    }
    expect(constant('NODEPOOL')).toBe(shell('scripts/preflight.sh', 'NODEPOOL'));
    expect(constant('NODEPOOL')).toBeTruthy();
  });

  it('reads the user pool no more: nobody signs in on a public site', () => {
    expect(text).not.toContain('cognito-idp');
    expect(text).not.toContain('CognitoDomain');
    expect(text).not.toContain('UserPoolId');
  });

  it('reads only outputs the templates have and settings preflight writes', () => {
    const outputs = [...text.matchAll(/stackOutput\(([A-Z_]+), '([A-Za-z]+)'\)/g)].map((match) => [match[1], match[2]]);
    expect(outputs).toEqual([['EDGE_STACK', 'DistributionDomainName']]);
    for (const [stack, name] of outputs) {
      expect(Object.keys(cfn(stack === 'EDGE_STACK' ? 'infra/edge.yaml' : 'infra/core.yaml').Outputs), name).toContain(name);
    }
    const settings = sorted(new Set([...text.matchAll(/\benv\.([A-Z_]+)/g)].map((match) => match[1])));
    expect(settings.length).toBeGreaterThan(2);
    for (const name of settings) expect(read('scripts/preflight.sh'), name).toContain(`export ${name}="`);
  });

  it('names the context on every kubectl call', () => {
    const calls = text.split('\n').filter((line) => line.includes("'kubectl'"));
    expect(calls.length).toBe(1);
    expect(calls[0]).toContain("['--context', env.KUBE_CONTEXT,");
  });

  it('asks the API for the routes it has, and for none that needs a session', () => {
    expect(read('packages/api/src/routes/snapshot.ts')).toContain("'/snapshot/:region'");
    expect(read('packages/api/src/routes/status.ts')).toContain("'/status'");
    expect(read('packages/api/src/routes/presence.ts')).toContain("'/presence'");
    expect(read('packages/api/src/routes/auth.ts')).toContain("'/auth/login'");
    expect(read('packages/api/src/routes/health.ts')).toContain("'/healthz'");
    expect(text).toContain('`/api/snapshot/${');
    expect(text).toContain("'/api/status'");
    expect(text).toContain("'/api/presence'");
    expect(text).toContain("'/auth/login'");
    expect(text).toContain("'/healthz'");
    expect(text).not.toContain('/api/me');
  });

  it('knows the visitor cookie and the marks of the screens by the names the app gives them', () => {
    expect(constant('VISITOR_COOKIE')).toBe(/^export const VISITOR_COOKIE = '([^']+)';/m.exec(read('packages/api/src/data/presence.ts'))?.[1]);
    expect(constant('VISITOR_COOKIE')).toBeTruthy();
    const marks = [
      ['tr[data-type]', 'packages/web/src/views/status/StatusTable.tsx', 'data-type={type}'],
      ['tr[data-candidate]', 'packages/web/src/views/find/FindTable.tsx', 'data-candidate={candidate.key}'],
      ['td[data-col="score"]', 'packages/web/src/views/find/FindTable.tsx', 'data-col="score"'],
      ['footer[data-statusbar]', 'packages/web/src/components/StatusBar.tsx', 'data-statusbar=""'],
      ['details[data-visitors="ok"]', 'packages/web/src/components/Visitors.tsx', 'data-visitors={state}'],
      ['[data-active]', 'packages/web/src/components/Visitors.tsx', 'data-active=""'],
      ['[data-total]', 'packages/web/src/components/Visitors.tsx', 'data-total=""'],
    ];
    for (const [selector, file, mark] of marks) {
      expect(text, selector).toContain(selector);
      expect(read(file), `${file}: ${mark}`).toContain(mark);
    }
  });
});
