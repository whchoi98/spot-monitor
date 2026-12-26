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
const SONNET = 'global.anthropic.claude-sonnet-5-6';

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
    expect(sorted(Object.keys(template.Parameters ?? {}))).toEqual(['AlarmEmail', 'ClusterName', 'ClusterSecurityGroupId', 'PublicBaseUrl', 'VpcId', 'VpcOriginSecurityGroupId']);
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

  it('protects the table from deletion and keeps point-in-time recovery on: the scores cannot be collected again', () => {
    const table = ofType('AWS::DynamoDB::Table')[0][1].Properties;
    expect(table.DeletionProtectionEnabled).toBe(true);
    expect(table.PointInTimeRecoverySpecification).toEqual({ PointInTimeRecoveryEnabled: true });
  });

  it('counts the successes of the jobs of this namespace in the container logs of the cluster', () => {
    const filters = ofType('AWS::Logs::MetricFilter');
    expect(filters).toHaveLength(1);
    const filter = filters[0][1].Properties;
    expect(filter.LogGroupName).toBe('/aws/containerinsights/${ClusterName}/application');
    expect(filter.FilterPattern.trim()).toBe(
      '{ ($.kubernetes.namespace_name = "spot-monitor") && ($.log_processed.ok IS TRUE) && (($.log_processed.region = "all") || ($.log_processed.job = "prices") || ($.log_processed.job = "catalog")) }',
    );
    // no default value: CloudWatch refuses one next to dimensions, and silence is what the alarms look for
    expect(filter.MetricTransformations).toEqual([
      {
        MetricNamespace: 'SpotMonitor',
        MetricName: 'JobSuccess',
        MetricValue: '1',
        Dimensions: [
          { Key: 'Job', Value: '$.log_processed.job' },
          { Key: 'Region', Value: '$.log_processed.region' },
        ],
      },
    ]);
    // the two fields and the value 'all' are what the collector writes
    const runner = read('packages/collector/src/runJob.ts');
    expect(runner).toContain('{ job, region, ok: true, count: outcome.count }');
    expect(runner).toContain("runOne(deps, job, 'all', fn)");
  });

  it('has one alarm for each job and Region that stays silent for longer than two of its runs, or a day and some hours', () => {
    const regions = JSON.parse(read('packages/shared/src/config/regions.json')).regions.map((region) => region.code);
    const HOUR = 3600;
    // job: [Regions, period, periods]
    const wanted = {
      prices: [regions, 600, 3],
      scores: [['all'], 1800, 2],
      forecast: [['all'], HOUR, 2],
      advisor: [['all'], 6 * HOUR, 2],
      catalog: [regions, HOUR, 27],
      models: [['all'], HOUR, 27],
    };
    const alarms = ofType('AWS::CloudWatch::Alarm').map(([, alarm]) => alarm.Properties);
    expect(sorted(alarms.map((alarm) => alarm.AlarmName))).toEqual(
      sorted(Object.entries(wanted).flatMap(([job, [of]]) => of.map((region) => `spot-monitor-job-${job}-${region}`))),
    );
    for (const alarm of alarms) {
      const { Job: job, Region: region } = Object.fromEntries(alarm.Dimensions.map(({ Name, Value }) => [Name, Value]));
      expect(alarm.AlarmName).toBe(`spot-monitor-job-${job}-${region}`);
      expect([alarm.Period, alarm.EvaluationPeriods], alarm.AlarmName).toEqual(wanted[job].slice(1));
      expect(alarm, alarm.AlarmName).toMatchObject({
        Namespace: 'SpotMonitor',
        MetricName: 'JobSuccess',
        Statistic: 'Sum',
        ComparisonOperator: 'LessThanThreshold',
        Threshold: 1,
        // no run at all writes no log line: that is the failure to find
        TreatMissingData: 'breaching',
        AlarmActions: ['AlarmTopic'],
        OKActions: ['AlarmTopic'],
      });
      expect(alarm.AlarmDescription, alarm.AlarmName).toBeTruthy();
    }
    // every CronJob has an alarm
    const jobs = parseAllDocuments(read('infra/k8s/cronjobs.yaml'), { logLevel: 'error' }).map((doc) => doc.toJS()).filter((doc) => doc?.kind === 'CronJob');
    expect(sorted(jobs.map((job) => job.metadata.name.replace('spot-monitor-', '')))).toEqual(sorted(Object.keys(wanted)));
  });

  it('sends the alarms to one topic, by mail only to the address of the parameter, which the template does not hold', () => {
    expect(ofType('AWS::SNS::Topic').map(([name, topic]) => [name, topic.Properties.TopicName])).toEqual([['AlarmTopic', 'spot-monitor-alarms']]);
    const subscriptions = ofType('AWS::SNS::Subscription').map(([, subscription]) => subscription);
    expect(subscriptions).toHaveLength(1);
    expect(subscriptions[0]).toMatchObject({ Condition: 'HasAlarmEmail', Properties: { TopicArn: 'AlarmTopic', Protocol: 'email', Endpoint: 'AlarmEmail' } });
    expect(template.Parameters.AlarmEmail).toMatchObject({ Type: 'String', Default: '', NoEcho: true });
    expect(read('infra/core.yaml')).not.toMatch(/[\w.]+@[\w-]+\.\w/);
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
    expect(models.filter((arn) => arn.includes('foundation-model/anthropic.claude-sonnet-5-6'))).toHaveLength(2);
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
    expect(models.every((arn) => arn.includes('claude-sonnet-5-6'))).toBe(true);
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
    expect(names('cronjobs')).toEqual(['CronJob/spot-monitor-prices', 'CronJob/spot-monitor-scores', 'CronJob/spot-monitor-advisor', 'CronJob/spot-monitor-catalog', 'CronJob/spot-monitor-models', 'CronJob/spot-monitor-forecast']);
    expect(names('backfill-job')).toEqual(['Job/spot-monitor-backfill']);
  });

  it('keeps every object in the spot-monitor namespace', () => {
    const objects = everything();
    expect(objects).toHaveLength(14);
    for (const object of objects) {
      if (object.kind === 'Namespace') continue;
      expect(object.metadata.namespace, `${object.kind}/${object.metadata.name}`).toBe('spot-monitor');
    }
  });

  it('gives every Pod template the general node pool, the injection opt-outs, a non-root user and a read-only root with /tmp', () => {
    const templates = podTemplates(everything());
    expect(templates).toHaveLength(8);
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
      // how hard Sonnet 5.6 works on an explanation; the API asks for one, the serving server it never calls
      FORECAST_EFFORT: 'medium',
      // explanations one address may have made in one UTC day, in each Pod
      FORECAST_PER_ADDRESS_DAY: '20',
      // the chat: the limits a visitor, an address and a day have, and the pair the measurement chose
      CHAT_PER_VISITOR: '30',
      CHAT_PER_ADDRESS: '90',
      // one address in one UTC day, in each Pod: a tenth of the site's day
      CHAT_PER_ADDRESS_DAY: '200',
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

  it('schedules the six jobs as the plan says, one run at a time and without retries', () => {
    const expected = {
      'spot-monitor-prices': ['*/10 * * * *', 540, 'prices'],
      'spot-monitor-scores': ['5,35 * * * *', 1500, 'scores'],
      'spot-monitor-advisor': ['15 */6 * * *', 300, 'advisor'],
      'spot-monitor-catalog': ['40 3 * * *', 900, 'catalog'],
      // after the instance catalog of the day
      'spot-monitor-models': ['50 3 * * *', 600, 'models'],
      // five minutes before the hour ends at the latest, so two runs never overlap
      'spot-monitor-forecast': ['25 * * * *', 3300, 'forecast'],
    };
    const jobs = manifest('cronjobs');
    expect(jobs).toHaveLength(6);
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
      const env = { TABLE_NAME: 'table_name-value', BUCKET_NAME: 'bucket_name-value' };
      // the forecast job alone calls the serving server, by its Service inside the namespace
      if (name === 'forecast') Object.assign(env, { CHRONOS_URL: 'http://spot-monitor-chronos.spot-monitor.svc:8080', FORECAST_EFFORT: 'medium' });
      expect(Object.fromEntries(spec.containers[0].env.map((entry) => [entry.name, entry.value])), name).toEqual(env);
    }
  });

  it('runs the forecast job as the advisor job runs, with its own name, more time and more memory', () => {
    const jobs = Object.fromEntries(manifest('cronjobs').map((job) => [job.metadata.name, job]));
    const forecast = jobs['spot-monitor-forecast'];
    // the serving server lets in the Pods with this name, and no others
    expect(forecast.spec.jobTemplate.spec.template.metadata.labels['app.kubernetes.io/name']).toBe('spot-monitor-forecast');
    expect(forecast.spec.jobTemplate.spec.template.spec.containers[0].resources).toEqual({ requests: { cpu: '250m', memory: '512Mi' }, limits: { cpu: '1', memory: '1Gi' } });
    // everything else is what the advisor job has
    const rest = (name) => {
      const copy = JSON.parse(JSON.stringify(jobs[`spot-monitor-${name}`]).replaceAll(`spot-monitor-${name}`, 'spot-monitor-job'));
      delete copy.spec.schedule;
      delete copy.spec.startingDeadlineSeconds;
      delete copy.spec.jobTemplate.spec.activeDeadlineSeconds;
      const container = copy.spec.jobTemplate.spec.template.spec.containers[0];
      delete container.command;
      delete container.env;
      delete container.resources;
      return copy;
    };
    expect(rest('forecast')).toEqual(rest('advisor'));
  });

  it('gives the API the effort of the explanations and no address of the serving server', () => {
    const [deployment] = manifest('api');
    const names = deployment.spec.template.spec.containers[0].env.map((entry) => entry.name);
    expect(names).toContain('FORECAST_EFFORT');
    expect(names).not.toContain('CHRONOS_URL');
    expect(read('infra/k8s/api.yaml')).not.toMatch(/chronos/i);
  });

  it('holds only the prices job back, and only while the deploy script says so', () => {
    const suspended = (value) => Object.fromEntries(manifest('cronjobs', { PRICES_SUSPEND: value }).map((job) => [job.metadata.name, job.spec.suspend ?? false]));
    expect(suspended('true')).toEqual({ 'spot-monitor-prices': true, 'spot-monitor-scores': false, 'spot-monitor-advisor': false, 'spot-monitor-catalog': false, 'spot-monitor-models': false, 'spot-monitor-forecast': false });
    expect(suspended('false')).toEqual({ 'spot-monitor-prices': false, 'spot-monitor-scores': false, 'spot-monitor-advisor': false, 'spot-monitor-catalog': false, 'spot-monitor-models': false, 'spot-monitor-forecast': false });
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
      ['[data-panel="flow"] [data-node]', 'packages/web/src/views/arch/ArchMap.tsx', 'data-node={id}'],
      ['[data-live-at="prices"]', 'packages/web/src/views/arch/FlowPanel.tsx', 'data-live-at="prices"'],
      ['[data-figure]', 'packages/web/src/views/arch/ModelPanel.tsx', 'data-figure=""'],
    ];
    for (const [selector, file, mark] of marks) {
      expect(text, selector).toContain(selector);
      expect(read(file), `${file}: ${mark}`).toContain(mark);
    }
  });
});

// ---------------------------------------------------------------- plan 3: the forecast serving
const MODEL_VALUES = {
  CHRONOS_IMAGE: 'registry.example/spot-monitor-chronos:0123456789ab',
  MODEL_BUCKET: 'model-bucket',
  MODEL_PREFIX: 'models/chronos-3-base/rev/',
  MODEL_LABEL: 'chronos-3-base@b65dbfd2',
  CHRONOS_SUSPEND: 'false',
};
const CHRONOS_VARIABLES = sorted(Object.keys(MODEL_VALUES));
const TWELVE_DIGITS = /(^|[^0-9])[0-9]{12}([^0-9]|$)/m;

describe('infra/forecast.yaml', () => {
  const template = cfn('infra/forecast.yaml');
  const resources = template.Resources ?? {};
  const ofType = (type) => Object.entries(resources).filter(([, resource]) => resource.Type === type);
  const only = (type) => {
    const found = ofType(type);
    expect(found, type).toHaveLength(1);
    return found[0][1].Properties;
  };
  const roleFor = (principal) =>
    ofType('AWS::IAM::Role')
      .map(([, role]) => role)
      .find((role) => JSON.stringify(role.Properties.AssumeRolePolicyDocument).includes(principal));
  const conditionsOf = (role, action) =>
    list(role?.Properties?.Policies)
      .flatMap((policy) => list(policy.PolicyDocument?.Statement))
      .filter((statement) => list(statement.Action).includes(action))
      .map((statement) => statement.Condition);

  it('takes the cluster name and gives the outputs the deploy script reads', () => {
    expect(Object.keys(template.Parameters ?? {})).toEqual(['ClusterName']);
    expect(template.Parameters.ClusterName.Default).toBe('icn-eks-01');
    expect(sorted(Object.keys(template.Outputs ?? {}))).toEqual(['BuildProjectName', 'ChronosRepositoryUri', 'ModelBucketName']);
    expect(template.Outputs.ChronosRepositoryUri.Value).toBe('ChronosRepository.RepositoryUri');
    expect(template.Outputs.ModelBucketName.Value).toBe('ModelBucket');
    expect(template.Outputs.BuildProjectName.Value).toBe('BuildProject');
  });

  it('keeps an image tag from being overwritten and empties the repository with the stack', () => {
    const repository = only('AWS::ECR::Repository');
    expect(repository.RepositoryName).toBe('spot-monitor-chronos');
    expect(repository.ImageTagMutability).toBe('IMMUTABLE');
    expect(repository.EmptyOnDelete).toBe(true);
  });

  it('keeps the model bucket private, encrypted and reachable over TLS only, without a fixed name', () => {
    const bucket = only('AWS::S3::Bucket');
    expect(bucket.BucketName).toBeUndefined();
    expect(bucket.PublicAccessBlockConfiguration).toEqual({ BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true });
    expect(JSON.stringify(bucket.BucketEncryption)).toContain('AES256');
    const rules = bucket.LifecycleConfiguration.Rules;
    expect(rules.some((rule) => rule.Status === 'Enabled' && rule.AbortIncompleteMultipartUpload?.DaysAfterInitiation >= 1)).toBe(true);
    const policy = only('AWS::S3::BucketPolicy');
    expect(policy.Bucket).toBe('ModelBucket');
    const text = JSON.stringify(policy.PolicyDocument);
    expect(text).toContain('"aws:SecureTransport":"false"');
    expect(text).toContain('"Effect":"Deny"');
  });

  it('builds in a privileged amd64 Linux container outside the VPC, from a source in the bucket', () => {
    const project = only('AWS::CodeBuild::Project');
    expect(project.Name).toBe('spot-monitor-chronos-build');
    expect(project.VpcConfig).toBeUndefined();
    expect(project.Environment).toMatchObject({ Type: 'LINUX_CONTAINER', ComputeType: 'BUILD_GENERAL1_LARGE', PrivilegedMode: true });
    expect(project.Environment.Image).toMatch(/^aws\/codebuild\/amazonlinux-x86_64-standard:/);
    expect(project.Source.Type).toBe('S3');
    expect(project.Source.Location).toMatch(/^\$\{ModelBucket\}\/build\//);
    expect(project.Artifacts).toEqual({ Type: 'NO_ARTIFACTS' });
    expect(project.ServiceRole).toBe('BuildRole.Arn');
    const variables = Object.fromEntries(project.Environment.EnvironmentVariables.map((v) => [v.Name, v.Value]));
    expect(variables).toEqual({ REPOSITORY_URI: 'ChronosRepository.RepositoryUri', MODEL_BUCKET: 'ModelBucket' });
    expect(project.LogsConfig.CloudWatchLogs).toEqual({ Status: 'ENABLED', GroupName: 'BuildLogGroup' });
    const logs = only('AWS::Logs::LogGroup');
    expect(logs.RetentionInDays).toBe(14);
    expect(logs.LogGroupName).toBe('/aws/codebuild/spot-monitor-chronos-build');
  });

  it('lets the build role write its own log, read build/*, write models/*, list the bucket and push to this repository, and nothing else', () => {
    const build = roleFor('codebuild.amazonaws.com');
    expect(build, 'a role CodeBuild assumes').toBeDefined();
    expect(actionsOf(build, 'logs')).toEqual(['logs:CreateLogStream', 'logs:PutLogEvents']);
    expect(resourcesOf(build, 'logs')).toEqual(['BuildLogGroup.Arn']);
    expect(actionsOf(build, 's3')).toEqual(['s3:GetObject', 's3:ListBucket', 's3:PutObject']);
    const s3 = statements(build).filter((s) => s.actions.some((action) => action.startsWith('s3:')));
    const on = (action) => s3.filter((s) => s.actions.includes(action)).flatMap((s) => s.resources);
    expect(on('s3:GetObject')).toEqual(['${ModelBucket.Arn}/build/*']);
    expect(on('s3:PutObject')).toEqual(['${ModelBucket.Arn}/models/*']);
    expect(on('s3:ListBucket')).toEqual(['ModelBucket.Arn']);
    expect(actionsOf(build, 'ecr')).toEqual([
      'ecr:BatchCheckLayerAvailability',
      'ecr:CompleteLayerUpload',
      'ecr:GetAuthorizationToken',
      'ecr:InitiateLayerUpload',
      'ecr:PutImage',
      'ecr:UploadLayerPart',
    ]);
    const all = statements(build);
    expect(sorted(new Set(all.flatMap((s) => s.actions).map((action) => action.split(':')[0])))).toEqual(['ecr', 'logs', 's3']);
    expect(all.every((s) => s.effect === 'Allow' && s.actions.every((action) => !action.includes('*')))).toBe(true);
    // the login token has no resource to name; every other action names one
    expect(all.filter((s) => s.resources.includes('*')).flatMap((s) => s.actions)).toEqual(['ecr:GetAuthorizationToken']);
    const push = all.filter((s) => s.actions.includes('ecr:PutImage')).flatMap((s) => s.resources);
    expect(push).toEqual(['ChronosRepository.Arn']);
  });

  it('lets the serving role read models/* and list that prefix only, with the trust policy of the core roles', () => {
    const serving = roleFor('"aws:RequestTag/kubernetes-service-account":"spot-monitor-chronos"');
    expect(serving, 'a role for the service account spot-monitor-chronos').toBeDefined();
    const all = statements(serving);
    expect(sorted(all.flatMap((s) => s.actions))).toEqual(['s3:GetObject', 's3:ListBucket']);
    expect(all.filter((s) => s.actions.includes('s3:GetObject')).flatMap((s) => s.resources)).toEqual(['${ModelBucket.Arn}/models/*']);
    expect(all.filter((s) => s.actions.includes('s3:ListBucket')).flatMap((s) => s.resources)).toEqual(['ModelBucket.Arn']);
    expect(conditionsOf(serving, 's3:ListBucket')).toEqual([{ StringLike: { 's3:prefix': ['models/*'] } }]);
    expect(all.every((s) => s.effect === 'Allow')).toBe(true);
    const coreTrust = JSON.stringify(cfn('infra/core.yaml').Resources.ApiRole.Properties.AssumeRolePolicyDocument);
    expect(JSON.stringify(serving.Properties.AssumeRolePolicyDocument)).toBe(coreTrust.replace('spot-monitor-api', 'spot-monitor-chronos'));
  });

  it('ties the serving role to the service account spot-monitor-chronos of the spot-monitor namespace', () => {
    const association = only('AWS::EKS::PodIdentityAssociation');
    expect(association).toMatchObject({ ClusterName: 'ClusterName', Namespace: 'spot-monitor', ServiceAccount: 'spot-monitor-chronos' });
    const [name] = String(association.RoleArn).split('.');
    expect(JSON.stringify(resources[name].Properties.AssumeRolePolicyDocument)).toContain('"aws:RequestTag/kubernetes-service-account":"spot-monitor-chronos"');
  });

  it('tags every resource that takes tags with Project=spot-monitor', () => {
    const untagged = Object.entries(resources)
      .filter(([, resource]) => resource.Type !== 'AWS::S3::BucketPolicy')
      .filter(([, resource]) => !list(resource.Properties.Tags).some((tag) => tag.Key === 'Project' && tag.Value === 'spot-monitor'))
      .map(([name]) => name);
    expect(untagged).toEqual([]);
    expect(Object.keys(resources).length).toBe(8);
  });

  it('holds no 12-digit number, and leaves the core template as it was', () => {
    expect(read('infra/forecast.yaml')).not.toMatch(TWELVE_DIGITS);
    expect(read('infra/forecast.yaml').length).toBeGreaterThan(0);
    expect(Object.keys(cfn('infra/core.yaml').Resources)).not.toContain('ChronosRepository');
  });
});

describe('infra/k8s/chronos.yaml', () => {
  const objects = manifest('chronos', MODEL_VALUES);
  const byKind = Object.fromEntries(objects.map((object) => [object.kind, object]));
  const cronjob = byKind.CronJob;
  const job = cronjob?.spec.jobTemplate.spec;
  const spec = job?.template.spec;
  const container = spec?.containers[0];
  const NAME = 'spot-monitor-chronos';
  const [pool] = manifest('gpu-nodepool');
  const forecast = manifest('cronjobs').find((object) => object.metadata.name === 'spot-monitor-forecast');

  it('holds four objects named spot-monitor-chronos in the spot-monitor namespace', () => {
    expect(objects.map((object) => `${object.kind}/${object.metadata.name}`)).toEqual([
      `ServiceAccount/${NAME}`,
      `CronJob/${NAME}`,
      `Service/${NAME}`,
      `NetworkPolicy/${NAME}`,
    ]);
    for (const object of objects) expect(object.metadata.namespace, object.kind).toBe('spot-monitor');
    expect(read('infra/k8s/chronos.yaml')).not.toContain('PodDisruptionBudget');
    expect(read('infra/k8s/chronos.yaml')).not.toContain('karpenter.sh/do-not-disrupt');
  });

  it('uses exactly its five substitution variables, and the files of the app do not use them', () => {
    const used = new Set([...read('infra/k8s/chronos.yaml').matchAll(/\$\{([A-Z_]+)\}/g)].map((match) => match[1]));
    expect(sorted(used)).toEqual(CHRONOS_VARIABLES);
    expect(VARIABLES.filter((name) => CHRONOS_VARIABLES.includes(name))).toEqual([]);
    expect(FILES).not.toContain('chronos');
  });

  it('starts three minutes before the forecast job, every hour, and one at a time', () => {
    // a new server is ready after about 2 minutes 40 seconds; the forecast job waits for a later one
    expect(cronjob.spec.schedule).toBe('22 * * * *');
    expect(forecast.spec.schedule).toBe('25 * * * *');
    expect(cronjob.spec.concurrencyPolicy).toBe('Forbid');
    expect([cronjob.spec.successfulJobsHistoryLimit, cronjob.spec.failedJobsHistoryLimit]).toEqual([1, 3]);
    expect(cronjob.spec.suspend).toBe(false);
    expect(manifest('chronos', { ...MODEL_VALUES, CHRONOS_SUSPEND: 'true' })[1].spec.suspend).toBe(true);
    expect(cronjob.metadata.annotations['spot-monitor/model']).toBe(MODEL_VALUES.MODEL_LABEL);
  });

  it('is not started late without the forecast job, nor the forecast job without it', () => {
    // After a pause a CronJob starts the run it missed. Both stop doing that at minute 30.
    const last = (object) => Number(object.spec.schedule.split(' ')[0]) * 60 + object.spec.startingDeadlineSeconds;
    expect(last(cronjob)).toBe(30 * 60);
    expect(last(forecast)).toBe(last(cronjob));
  });

  it('gets another Pod when its Spot node is reclaimed, and ends before the next one starts in any case', () => {
    expect(job.podFailurePolicy).toEqual({ rules: [{ action: 'Ignore', onPodConditions: [{ type: 'DisruptionTarget', status: 'True' }] }] });
    expect(job.backoffLimit).toBe(2);
    expect(spec.restartPolicy).toBe('Never');
    expect(job.activeDeadlineSeconds).toBe(2400);
    // it is there for as long as the forecast job may wait for it, and for its six minutes of work
    const start = Number(cronjob.spec.schedule.split(' ')[0]) * 60;
    expect(start + job.activeDeadlineSeconds).toBeGreaterThanOrEqual(25 * 60 + 1200 + 600);
    expect(job.activeDeadlineSeconds).toBeLessThan(3600);
    expect(read('packages/collector/src/forecast/http.ts')).toContain('readyWaitMs ?? 1_200_000');
  });

  it('runs on a node of its own node pool', () => {
    expect(spec.serviceAccountName).toBe(NAME);
    expect(spec.nodeSelector).toEqual({ 'karpenter.sh/nodepool': pool.metadata.name });
    expect(spec.affinity).toBeUndefined();
    const [taint] = pool.spec.template.spec.taints;
    expect(spec.tolerations).toEqual([{ key: taint.key, operator: 'Equal', value: taint.value, effect: taint.effect }]);
    expect(taint).toEqual({ key: 'nvidia.com/gpu', value: 'spot-monitor', effect: 'NoSchedule' });
  });

  it('asks for one GPU, 1 CPU and 6Gi, with a memory limit of 12Gi', () => {
    expect(container.resources).toEqual({ requests: { cpu: '1', memory: '6Gi' }, limits: { memory: '12Gi', 'nvidia.com/gpu': 1 } });
  });

  it('carries the injection opt-outs, a non-root user, a read-only root and the two scratch folders', () => {
    const annotations = job.template.metadata.annotations;
    for (const language of ['python', 'java', 'nodejs', 'dotnet']) expect(annotations[`instrumentation.opentelemetry.io/inject-${language}`], language).toBe('false');
    expect(annotations['sidecar.istio.io/inject']).toBe('false');
    expect(Object.keys(annotations)).toHaveLength(5);
    expect(spec.securityContext).toMatchObject({ runAsNonRoot: true, runAsUser: 65532, runAsGroup: 65532, seccompProfile: { type: 'RuntimeDefault' } });
    expect(container.securityContext).toEqual({ allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ['ALL'] } });
    const mounts = Object.fromEntries(container.volumeMounts.map((mount) => [mount.mountPath, mount.name]));
    expect(sorted(Object.keys(mounts))).toEqual(['/models', '/tmp']);
    const volume = (path) => spec.volumes.find((v) => v.name === mounts[path]);
    expect(volume('/tmp').emptyDir).toBeDefined();
    expect(volume('/models').emptyDir).toEqual({ sizeLimit: '8Gi' });
    expect(spec.hostNetwork).toBeUndefined();
  });

  it('reads the model from the bucket and never asks Hugging Face', () => {
    expect(container.image).toBe(MODEL_VALUES.CHRONOS_IMAGE);
    expect(Object.fromEntries(container.env.map((entry) => [entry.name, entry.value]))).toEqual({
      MODEL_BUCKET: MODEL_VALUES.MODEL_BUCKET,
      MODEL_PREFIX: MODEL_VALUES.MODEL_PREFIX,
      MODEL_LABEL: MODEL_VALUES.MODEL_LABEL,
      HF_HUB_OFFLINE: '1',
      TRANSFORMERS_OFFLINE: '1',
      HOME: '/tmp',
      IDLE_SECONDS: '600',
    });
    expect(read('infra/k8s/chronos.yaml')).not.toContain('HF_TOKEN');
  });

  it('waits up to 15 minutes for the model, then asks /readyz for readiness and /healthz for liveness', () => {
    expect(container.ports).toEqual([{ name: 'http', containerPort: 8080 }]);
    expect(container.startupProbe).toMatchObject({ httpGet: { path: '/readyz', port: 'http' }, periodSeconds: 10, failureThreshold: 90 });
    expect(container.readinessProbe.httpGet).toEqual({ path: '/readyz', port: 'http' });
    expect(container.livenessProbe.httpGet).toEqual({ path: '/healthz', port: 'http' });
  });

  it('is reached inside the cluster on port 8080, and only by the Pods of the forecast job', () => {
    const labels = { 'app.kubernetes.io/name': NAME };
    const service = byKind.Service;
    expect(service.spec).toMatchObject({ type: 'ClusterIP', selector: labels, ports: [{ name: 'http', port: 8080, targetPort: 'http' }] });
    const policy = byKind.NetworkPolicy;
    expect(policy.spec.podSelector).toEqual({ matchLabels: labels });
    expect(policy.spec.policyTypes).toEqual(['Ingress']);
    expect(policy.spec.ingress).toEqual([
      { from: [{ podSelector: { matchLabels: { 'app.kubernetes.io/name': 'spot-monitor-forecast' } } }], ports: [{ protocol: 'TCP', port: 8080 }] },
    ]);
    expect(job.template.metadata.labels['app.kubernetes.io/name']).toBe(NAME);
  });
});

describe('infra/k8s/gpu-nodepool.yaml', () => {
  const objects = manifest('gpu-nodepool');
  const [pool] = objects;
  const template = pool?.spec.template;

  it('is one node pool with a name of its own, marked as part of this site', () => {
    expect(objects).toHaveLength(1);
    expect([pool.apiVersion, pool.kind, pool.metadata.name]).toEqual(['karpenter.sh/v1', 'NodePool', 'chronos-gpu']);
    expect(pool.metadata.labels).toEqual({ 'app.kubernetes.io/part-of': 'spot-monitor' });
    // nothing to fill in, and not a file of the manifests step
    expect(read('infra/k8s/gpu-nodepool.yaml')).not.toContain('${');
    expect(FILES).not.toContain('gpu-nodepool');
  });

  // The cluster lets every Pod that asks for a GPU tolerate nvidia.com/gpu with any value, so the
  // taint does not keep the Pods of other projects away. Of two pools with the same weight Karpenter
  // takes the one with the later name first.
  it('comes after the shared node pool gpu for the Pods that fit both', () => {
    const first = [pool, { metadata: { name: 'gpu' }, spec: {} }]
      .sort((a, b) => (b.spec.weight ?? 0) - (a.spec.weight ?? 0) || (a.metadata.name > b.metadata.name ? -1 : 1))[0];
    expect(first.metadata.name).toBe('gpu');
  });

  it('takes Spot capacity, and On-Demand when there is none, of four sizes with one 24 GB GPU', () => {
    expect(template.spec.requirements).toEqual([
      { key: 'kubernetes.io/arch', operator: 'In', values: ['amd64'] },
      { key: 'kubernetes.io/os', operator: 'In', values: ['linux'] },
      { key: 'karpenter.sh/capacity-type', operator: 'In', values: ['spot', 'on-demand'] },
      { key: 'karpenter.k8s.aws/instance-family', operator: 'In', values: ['g6', 'g5'] },
      { key: 'karpenter.k8s.aws/instance-size', operator: 'In', values: ['xlarge', '2xlarge'] },
    ]);
    expect(template.spec.nodeClassRef).toEqual({ group: 'karpenter.k8s.aws', kind: 'EC2NodeClass', name: 'accelerator' });
    // the NVIDIA device plugin of the cluster runs on the nodes with this label
    expect(template.metadata.labels).toEqual({ 'node-pool': 'gpu' });
  });

  it('has one GPU at most, and gives the node back when it is empty or an hour old', () => {
    expect(pool.spec.limits).toEqual({ 'nvidia.com/gpu': '1' });
    expect(pool.spec.disruption).toEqual({ consolidationPolicy: 'WhenEmpty', consolidateAfter: '30s' });
    expect(template.spec.expireAfter).toBe('1h');
    expect(template.spec.terminationGracePeriod).toBe('5m');
  });
});

describe('serving/chronos image and build', () => {
  const dockerfile = read('serving/chronos/Dockerfile');
  const requirements = read('serving/chronos/requirements.txt');
  const buildspec = read('serving/chronos/buildspec.yml');

  it('builds from a Python 3.12 base pinned by its digest, and runs as user 65532 on port 8080', () => {
    expect(dockerfile).toMatch(/^ARG PYTHON=public\.ecr\.aws\/docker\/library\/python:3\.12-slim@sha256:[0-9a-f]{64}$/m);
    const lines = dockerfile.split('\n');
    expect(lines.filter((line) => line.startsWith('FROM '))).toEqual(['FROM ${PYTHON}']);
    expect(lines.filter((line) => line.startsWith('USER '))).toEqual(['USER 65532:65532']);
    expect(lines).toContain('EXPOSE 8080');
    expect(lines).toContain('CMD ["python", "server.py"]');
    // the tests run inside the image, so it carries them and the contract files
    for (const part of ['server.py', 'validate.py', 'pipeline.py', 'model_store.py', 'contract', 'tests']) expect(dockerfile, part).toContain(part);
    expect(dockerfile).not.toContain('chronos-check');
  });

  it('pins torch, chronos-forecasting 3.0.0 and boto3 to exact versions', () => {
    const pins = Object.fromEntries(
      requirements
        .split('\n')
        .filter((line) => line && !line.startsWith('#'))
        .map((line) => line.split('==')),
    );
    expect(sorted(Object.keys(pins))).toEqual(['boto3', 'chronos-forecasting', 'torch']);
    expect(pins['chronos-forecasting']).toBe('3.0.0');
    for (const version of Object.values(pins)) expect(version).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('builds the image, runs the serving tests inside it and pushes the tag it was given', () => {
    const spec = parse(buildspec);
    expect(spec.version).toBe(0.2);
    expect(buildspec).toContain('$BUILD_MODE');
    expect(buildspec).toContain('"$REPOSITORY_URI:$IMAGE_TAG"');
    const test = buildspec.indexOf('-m unittest discover -s tests -t .');
    const push = buildspec.indexOf('docker push');
    expect(test).toBeGreaterThan(0);
    expect(push).toBeGreaterThan(test);
  });

  it('copies two model files from Hugging Face without a token and writes _COMPLETE last', () => {
    expect(buildspec).not.toContain('HF_TOKEN');
    expect(buildspec).not.toMatch(/Authorization/i);
    expect(buildspec).toContain('https://huggingface.co/$MODEL_REPO/resolve/$MODEL_REVISION');
    expect(/for file in ([a-z. ]+); do/.exec(buildspec)?.[1].split(' ')).toEqual(['config.json', 'model.safetensors']);
    expect(buildspec).toContain('models/$MODEL_NAME/$MODEL_REVISION');
    const marker = buildspec.lastIndexOf('_COMPLETE');
    expect(marker).toBeGreaterThan(buildspec.indexOf('done'));
    expect(buildspec.slice(marker)).not.toContain('model.safetensors');
  });

  it('holds no 12-digit number in the three files', () => {
    for (const text of [dockerfile, requirements, buildspec]) {
      expect(text.length).toBeGreaterThan(0);
      expect(text).not.toMatch(TWELVE_DIGITS);
    }
  });
});

describe('scripts/deploy.sh forecast', () => {
  const text = read('scripts/deploy.sh');
  const shell = (name) => new RegExp(`^${name}="([^"]+)"`, 'm').exec(text)?.[1];

  it('names the stack, the server and the node pool as the template and the manifests do', () => {
    expect(shell('FORECAST_STACK')).toBe('spot-monitor-forecast');
    expect(shell('CHRONOS_NAME')).toBe('spot-monitor-chronos');
    expect(cfn('infra/forecast.yaml').Resources.ChronosRepository.Properties.RepositoryName).toBe(shell('CHRONOS_NAME'));
    expect(shell('GPU_POOL')).toBe(manifest('gpu-nodepool')[0].metadata.name);
  });

  it('fills exactly the variables chronos.yaml takes, and keeps that file out of the manifests step', () => {
    const filled = /^CHRONOS_VARS='([^']+)'$/m.exec(text)?.[1] ?? '';
    expect(sorted(filled.split(' '))).toEqual(CHRONOS_VARIABLES.map((name) => `\${${name}}`));
    expect(/^MANIFEST_FILES="([^"]+)"$/m.exec(text)?.[1]).not.toContain('chronos');
  });

  it('reads only outputs the forecast template has and passes only a parameter it takes', () => {
    const outputs = sorted(new Set([...text.matchAll(/json_output "\$forecast" ([A-Za-z]+)/g)].map((match) => match[1])));
    expect(outputs).toEqual(['BuildProjectName', 'ChronosRepositoryUri', 'ModelBucketName']);
    expect(sorted(Object.keys(cfn('infra/forecast.yaml').Outputs))).toEqual(outputs);
    expect(text).toMatch(/deploy_stack "\$FORECAST_STACK" "\$SM_ROOT\/infra\/forecast\.yaml" "ClusterName=\$CLUSTER_NAME"/);
  });

  it('reads the model sizes from serving/chronos/models.json', () => {
    expect(text).toContain('serving/chronos/models.json');
    expect(sorted(Object.keys(JSON.parse(read('serving/chronos/models.json'))))).toEqual(['base', 'large']);
  });
});

describe('packages/forecast', () => {
  const dockerfile = read('Dockerfile');
  const stages = dockerfile.split(/^(?=FROM )/m).filter((stage) => stage.startsWith('FROM '));
  const sourcesOf = (dir) =>
    existsSync(join(root, dir))
      ? readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile() && /\.(ts|tsx|mjs|json)$/.test(entry.name))
          .map((entry) => join(entry.parentPath, entry.name))
      : [];

  it('is in the image: its package.json in both stages and its built files in the run stage', () => {
    expect(stages).toHaveLength(2);
    for (const stage of stages) expect(stage).toMatch(/^COPY packages\/forecast\/package\.json packages\/forecast\/$/m);
    expect(stages[1]).toMatch(/^COPY --from=build \/app\/packages\/forecast\/dist packages\/forecast\/dist$/m);
    // npm ci of the run stage reads every workspace package.json before it installs
    const install = stages[1].indexOf('RUN npm ci');
    expect(install).toBeGreaterThan(stages[1].indexOf('COPY packages/forecast/package.json'));
  });

  it('is built and tested with the other packages', () => {
    expect(JSON.parse(read('tsconfig.json')).references.map((r) => r.path)).toContain('packages/forecast');
    expect(read('vitest.config.ts')).toContain("'@spot-monitor/forecast': src('forecast')");
    expect(read('vitest.config.ts')).toContain("include: ['packages/forecast/src/**/*.test.ts']");
    for (const pkg of ['api', 'collector']) {
      expect(JSON.parse(read(`packages/${pkg}/package.json`)).dependencies, pkg).toHaveProperty('@spot-monitor/forecast');
      expect(JSON.parse(read(`packages/${pkg}/tsconfig.json`)).references.map((r) => r.path), pkg).toContain('../forecast');
    }
  });

  it('declares the SDK it calls Bedrock with', () => {
    const dependencies = JSON.parse(read('packages/forecast/package.json') || '{}').dependencies ?? {};
    expect(Object.keys(dependencies).sort()).toEqual(['@anthropic-ai/bedrock-sdk', '@anthropic-ai/sdk', '@spot-monitor/shared', '@spot-monitor/store', 'zod']);
  });

  it('stays out of the browser: neither the shared package nor the web package imports it or the SDK', () => {
    const files = [...sourcesOf('packages/shared/src'), ...sourcesOf('packages/web/src'), join(root, 'packages/shared/package.json'), join(root, 'packages/web/package.json')];
    expect(files.length).toBeGreaterThan(50);
    const offenders = files.filter((file) => /@spot-monitor\/forecast|@anthropic-ai\//.test(readFileSync(file, 'utf8')));
    expect(offenders.map((file) => file.slice(root.length))).toEqual([]);
  });

  it('names the one model it asks for an explanation', () => {
    const source = read('packages/forecast/src/explain.ts');
    expect(source).toContain(`EXPLAIN_MODEL = '${SONNET}'`);
    expect(source.match(/anthropic\.claude-[a-z0-9-]+/g) ?? []).toEqual(['anthropic.claude-sonnet-5-6']);
    for (const key of ['thinking', 'tool_choice', 'temperature', 'top_p', 'top_k']) expect(source, key).not.toMatch(new RegExp(`\\b${key}\\s*:`));
  });
});
