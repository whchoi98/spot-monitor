# Spot Monitor 구현 계획 1: 현황 대시보드와 첫 배포

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development 또는 superpowers:executing-plans로 이 계획을 작업 단위로 실행한다. 단계는 체크박스(`- [ ]`)로 추적한다.

**Goal:** 4개 리전의 Spot 가격, 할인율, placement score, 중단 빈도 구간을 수집해 현황 화면과 수집 상태 화면으로 보여 주는 PWA를 `icn-eks-01`에 배포한다.

**Architecture:** 수집 CronJob이 EC2 API와 Spot Advisor 데이터를 읽어 DynamoDB(시계열)와 S3(작업별 최신 값, 리전별 스냅샷)에 쓴다. 무상태 API Pod 2개가 S3 스냅샷을 1분마다 조건부 요청으로 확인해 화면에 전달하고 React 화면이 브라우저에서 필터링과 정렬을 한다. 접속 경로는 CloudFront, VPC origin, 내부 ALB, Pod 순서이고 Cognito 로그인을 거친다.

**Tech Stack:** Node.js 24, TypeScript 7.1, npm workspaces, Fastify 5.12, zod 4, AWS SDK v3, jose 6, React 19.3, Vite 8, ztd-charts 0.14.0, @tanstack/react-virtual 3, vite-plugin-pwa 2, Vitest 5, Playwright 1.66, CloudFormation, AWS Load Balancer Controller 3.7.1.

**Spec:** `docs/superpowers/specs/2026-12-19-spot-monitor-design.md`

## 계획의 범위

설계 문서는 서로 독립적으로 동작하는 네 부분으로 나뉜다. 이 문서는 계획 1이고 나머지는 차례가 오면 작성한다.

| 계획 | 내용 | 배포 |
|---|---|---|
| 1 (이 문서) | 저장소, 수집(catalog, prices, advisor, scores), 스냅샷, API, 현황 화면, 수집 상태 화면, PWA, AWS 리소스 전체, 첫 배포 | 스택 2개와 매니페스트 |
| 2 | GPU와 모델: `models` 작업, 적합성 계산, 화면 | 이미지 교체, CronJob 1개 추가 |
| 3 | 예측: Sonnet 5.5 호출, 오차 계산, 관심 목록, 화면 | 이미지 교체, CronJob 1개 추가 |
| 4 | 챗봇: 도구 7개, Haiku 5.5 SSE, 패널 | 이미지 교체 |

계획 1의 `core` 템플릿은 계획 2~4에 필요한 권한(Bedrock 추론 프로파일 2개, 테이블 TTL)을 미리 포함한다. AWS 리소스 승인은 계획 1에서 한 번 받는다.

## Global Constraints

- 대상 리전은 `us-east-1`, `us-west-2`, `ap-northeast-1`, `ap-northeast-2`이고 목록은 `packages/shared/src/config/regions.json` 한 곳에서만 읽는다. 리전 코드를 다른 파일에 쓰지 않는다.
- 클러스터 `icn-eks-01`에는 네임스페이스 `spot-monitor`에 추가만 한다. 공용 애드온, NodePool, 다른 프로젝트의 스택은 변경하지 않는다. 모든 kubectl 명령에 `--context icn-eks-01`을 명시한다.
- Pod 템플릿마다 `nodeSelector karpenter.sh/nodepool: general`, `instrumentation.opentelemetry.io/inject-{python,java,nodejs,dotnet}: "false"`, 루트가 아닌 사용자(65532), 읽기 전용 루트 파일 시스템을 설정한다.
- 접속 경로는 CloudFront, VPC origin, 내부 ALB(프라이빗 서브넷), Pod(프라이빗 서브넷)뿐이다. ALB 보안 그룹은 `CloudFront-VPCOrigins-Service-SG`에서 오는 80 포트만 허용하고 리스너의 기본 동작은 403이다.
- 비밀번호, 계정 ID, ARN, CloudFront 주소, Cognito ID, 보안 그룹과 서브넷 ID를 추적 대상 파일에 쓰지 않는다. 실제 값은 `infra/env.local.sh`(git 제외)에만 둔다. 모든 작업은 `npm run check`(식별자 검사 포함) 통과로 끝난다.
- 모델 ID는 `global.anthropic.claude-haiku-5-5`와 `global.anthropic.claude-sonnet-5-5`이고 다른 모델로 바꾸지 않는다.
- 화면 문구는 한국어와 영어 쌍으로 `packages/shared/src/i18n`에 둔다. 한국어는 오픈웨이트, 선택하다, 버전, 컬럼, 프론트엔드, 오레곤 표기를 따른다. 코드 주석과 커밋 메시지는 영어로 쓴다.
- 화면에는 보라색 그라데이션, 글로우, 이모지 레이블, 알약 모양 배지, 박스 한쪽의 강조 막대, 옆 탭 모양 카드를 쓰지 않는다. 외부 글꼴과 외부 스크립트를 불러오지 않는다.
- 값이 없으면 `null`로 저장하고 화면에 `-`와 사유를 표시한다. 0이나 이전 값을 대신 쓰지 않는다. 시각은 epoch 초(UTC)로 저장한다.
- 커밋과 푸시는 사용자가 요청할 때만 한다. 이 폴더는 git 저장소가 아니므로 작업의 마지막 단계는 커밋 대신 `npm run check` 통과다.
- AWS 리소스를 만드는 단계는 작업 20뿐이다. 그 전에 변경 내용과 비용 상한을 한 번에 보여 주고 승인을 받는다. 작업 1~19의 AWS 호출은 조회와 Bedrock 확인 호출(1 USD 미만)뿐이다.

## Review Focus

설계 문서가 암시하지만 기능 테스트만으로는 놓치기 쉬운 조건이다. 각 줄의 테스트는 괄호 안 작업에 포함했다.

1. **값의 일부가 없는 타입.** AZ에 제공되지만 가격이 아직 없거나, On-Demand 가격이나 점수가 없는 타입은 `-`로 표시되고 정렬에서 방향과 관계없이 마지막에 온다. `NaN`, `0`, `undefined`가 화면에 나오지 않는다. (작업 3, 9, 13)
2. **리전 하나의 수집 실패.** 한 리전의 EC2 호출이 실패해도 나머지 리전은 갱신되고 실패한 리전은 이전 값과 이전 수집 시각을 유지하며 수집 상태에 오류가 기록된다. (작업 5, 6, 8)
3. **수집이 멈춘 뒤의 화면.** CronJob이 멈추거나 S3 조회가 실패하면 API는 마지막 스냅샷을 계속 전달하고 화면은 수집 시각의 경과 시간을 표시한다. 스냅샷이 한 번도 없으면 503과 사유를 반환하고 `/healthz`는 200을 유지한다. (작업 11, 13, 15)
4. **사용 중 세션 만료.** 폴링 요청이 401을 받으면 화면은 로그인으로 한 번만 이동하고 서비스 워커는 401 응답을 캐시하지 않는다. (작업 12, 16, 17)
5. **작업 사이의 불일치.** 가격 응답에 카탈로그에 없는 타입이나 AZ가 있어도 스냅샷 생성이 실패하지 않고 그 항목은 다음 catalog 실행 뒤에 표시된다. 첫 적재 Job이 노드 교체로 다시 실행돼도 결과가 같다. (작업 6, 9)

## 파일 구조

```
package.json, tsconfig.base.json, vitest.config.ts, Dockerfile, README.md
packages/shared     브라우저와 서버가 함께 쓰는 타입, 리전 설정, 인스턴스 이름 처리, 현황 계산, 문구
packages/store      DynamoDB와 S3 접근(인터페이스, AWS 구현, 메모리와 파일 구현)
packages/collector  수집 CLI와 작업(catalog, prices, backfill, advisor, scores), 스냅샷 생성
packages/api        Fastify 서버(로그인, 스냅샷, 카탈로그, 이력, 수집 상태, 정적 파일)
packages/web        React 화면(현황, 타입 상세, 수집 상태), PWA
fixtures/           저장해 둔 AWS 응답 예시(테스트용)
infra/              core.yaml, edge.yaml, env.example.sh, k8s/*.yaml
scripts/            preflight, deploy, create-user, pause, cleanup, check-identifiers, verify-live, record-fixtures, bedrock-check
```

패키지 이름은 `@spot-monitor/<폴더 이름>`이다. `shared`는 Node.js 전용 모듈을 가져오지 않는다.

**저장 위치.** DynamoDB 테이블 1개(`pk`, `sk` 문자열 키, `ttl` 속성)와 S3 버킷 1개를 쓴다.

| 데이터 | 키 | 값 |
|---|---|---|
| 가격 시계열 | `pk=P#<region>#<type>#<az>`, `sk=<YYYY-MM-DD>` | `pts`: `[epoch초, USD]` 목록 |
| 점수 시계열 | `pk=S#<region>#<configId>#<azId>`, `sk=<YYYY-MM-DD>` | `pts`: `[epoch초, 점수]` 목록. 값이 바뀐 때와 UTC 날짜가 바뀐 뒤 첫 실행에만 추가한다. |
| 수집 상태 | `pk=M#collect`, `sk=<job>#<region 또는 all>` | `okAt`, `count`, `errAt`, `err` |
| 점수 진행 상태 | `pk=M#collect`, `sk=scores#rollout` | `intervalSec`, `lastRunAt`, `lastLimitErrAt`, `newDay`, `newCount`, `gpuAllActiveAt`, `maxActive` |
| 점수 요청 구성 | `pk=C#score`, `sk=<region>#<configId>` | `kind`, `types`, `state`, `reason`, `firstOkAt`, `lastOkAt`, `lastErrAt`, `lastErr` |
| 작업별 최신 값 | S3 `state/prices/<region>.json.gz`, `state/scores/<region>.json.gz`, `state/advisor.json.gz` | 각 작업만 자기 파일에 쓴다. |
| 스냅샷 | S3 `snapshots/<region>.json.gz` | `RegionSnapshot`. 메타데이터 `built-at` |
| 카탈로그 | S3 `catalog/instances.json.gz` | `InstanceCatalog` |
| Advisor 변경 기록 | S3 `advisor/history/<YYYY-MM-DD>.json.gz` | 내용이 바뀐 날만 |

`configId`는 GPU 타입이면 `t:<type>`, 일반 계열이면 `f:<family>`다. 작업마다 자기 파일에만 쓰므로 두 작업이 같은 파일을 덮어쓰는 일이 없다. 스냅샷은 어느 작업이든 끝날 때 네 파일을 읽어 다시 만든다.

---

### Task 1: 저장소 골격과 검사 명령

**Files:**
- Create: `package.json`, `tsconfig.base.json`, `vitest.config.ts`, `.gitignore`, `.dockerignore`, `.nvmrc`, `README.md`
- Create: `packages/{shared,store,collector,api,web}/package.json`, `packages/{shared,store,collector,api,web}/tsconfig.json`
- Create: `scripts/check-identifiers.sh`
- Test: `scripts/check-identifiers.test.sh`

**Interfaces:**
- Produces: `npm run check`(`typecheck`, `test`, `scripts/check-identifiers.sh` 순서), `npm run build`, `npm test`. 이후 모든 작업이 이 명령으로 끝난다.

- [ ] **Step 1: 식별자 검사의 테스트 작성** (`scripts/check-identifiers.test.sh`)

임시 폴더에 아래 문자열을 가진 파일을 하나씩 만들고 검사 스크립트를 실행한다. 값은 모두 가짜다.

```bash
expect_hit  'arn:aws:iam::123456789012:role/x'                      aws-account-id
expect_hit  'd111111abcdef8.cloudfront.net'                         cloudfront-domain
expect_hit  'sg-0123456789abcdef0'                                  security-group-id
expect_hit  'subnet-0123456789abcdef0'                              subnet-id
expect_hit  'vpc-0123456789abcdef0'                                 vpc-id
expect_hit  'ap-northeast-2_AbCdEfGhI'                              cognito-pool-id
expect_hit  'https://x.auth.ap-northeast-2.amazoncognito.com'       cognito-domain
expect_clean 'apne2-az1 us-east-1a g6e.4xlarge 2026-12-19'          # AZ와 타입 이름은 식별자가 아니다
expect_clean_path infra/env.local.sh 'sg-0123456789abcdef0'         # git 제외 파일은 검사하지 않는다
```

`expect_hit`은 종료 코드 1과 출력의 패턴 이름을, `expect_clean`은 종료 코드 0을 확인한다.

- [ ] **Step 2: 실행해 실패 확인.** `bash scripts/check-identifiers.test.sh`, 기대 결과: 스크립트가 없어 실패
- [ ] **Step 3: `scripts/check-identifiers.sh` 작성.** `apps/cma/scripts/check-identifiers.sh`를 옮긴다. 다른 점은 두 가지다. git이 없어도 동작하도록 `find`로 파일을 찾고 `node_modules`, `dist`, `.local-data`, `infra/env.local.sh`, `playwright-report`, `test-results`를 제외한다. 패턴 이름은 Step 1의 일곱 개를 쓴다. 인자로 폴더를 받고 기본값은 저장소 루트다.
- [ ] **Step 4: 골격 작성.** 루트 `package.json`에 `"workspaces": ["packages/*"]`, `"type": "module"`, `"engines": {"node": ">=24"}`를 설정한다. `tsconfig.base.json`은 `strict`, `noUncheckedIndexedAccess`, `module: NodeNext`, `target: ES2023`이다. `vitest.config.ts`는 패키지별 프로젝트와 `passWithNoTests: true`를 설정한다. `README.md`는 한 문단 설명과 `docs/`로 가는 링크만 둔다(20줄 이하).
- [ ] **Step 5: 확인.** `npm install && npm run check`, 기대 결과: 종료 코드 0. `bash scripts/check-identifiers.test.sh`, 기대 결과: 9개 통과

### Task 2: Bedrock 확인 호출

설계 문서 5.6과 11이 구현의 첫 작업으로 정한 확인이다. 결과로 SDK 클라이언트, `effort` 값, 작업 18의 IAM 정책을 확정한다.

**Files:**
- Create: `scripts/bedrock-check.mjs`
- Modify: `packages/api/package.json`(의존성 `@anthropic-ai/bedrock-sdk`)
- Modify: 이 문서의 "이후 계획" 장(확인 결과 표)

- [ ] **Step 1: 문서 읽기.** `claude-api` 스킬을 호출하고 `typescript/claude-api/README.md`, `streaming.md`, `tool-use.md`, `shared/platform-availability.md`의 Amazon Bedrock 부분을 읽는다. SDK 사용법을 추측으로 쓰지 않는다.
- [ ] **Step 2: 스크립트 작성.** 리전 `ap-northeast-2`에서 아래를 3회씩 호출하고 표로 출력한다. 하나라도 실패하면 종료 코드 1이다.

| 호출 | 설정 | 측정 값 |
|---|---|---|
| Haiku 5.5 스트리밍, 도구 1개(`get_time`, 입력 없음) | `effort` `low`와 `medium`, 문서에 있는 Bedrock 클라이언트마다 | 첫 이벤트까지의 시간, 첫 텍스트까지의 시간, 도구 호출 여부 |
| Sonnet 5.5 구조화된 출력(`output_config.format`, 스키마 `{low, mid, high}` 숫자 3개) | 기본 thinking, `tool_choice` 미지정 | 전체 시간, 스키마 일치 여부, 사용 토큰 |

- [ ] **Step 3: 실행.** `node scripts/bedrock-check.mjs`, 기대 결과: 모든 행 성공. 비용은 1 USD 미만이다.
- [ ] **Step 4: 결과 기록.** 선택한 클라이언트(첫 텍스트 중앙값이 짧은 쪽), Haiku의 `effort`(첫 텍스트 중앙값이 2.5초 이내인 가장 높은 값), 호출에 필요했던 IAM 액션과 리소스 형식을 이 문서의 "이후 계획" 장 표에 쓴다. IAM 형식이 작업 18의 정책과 다르면 작업 18의 정책을 고친다.
- [ ] **Step 5: 확인.** `npm run check`

### Task 3: shared: 리전 설정, 타입, 인스턴스 이름, 현황 계산

**Files:**
- Create: `packages/shared/src/config/regions.json`, `packages/shared/src/{regions,types,instance,status,series,format,index}.ts`
- Test: `packages/shared/src/{regions,instance,status,series,format}.test.ts`

**Interfaces:**
- Produces:

```ts
// regions.ts  (regions.json: [{code:'us-east-1',short:'iad',ko:'버지니아 북부',en:'N. Virginia'},
//   {code:'us-west-2',short:'pdx',ko:'오레곤',en:'Oregon'}, {code:'ap-northeast-1',short:'nrt',ko:'도쿄',en:'Tokyo'},
//   {code:'ap-northeast-2',short:'icn',ko:'서울',en:'Seoul'}], homeRegion:'ap-northeast-2')
export interface RegionInfo { code: string; short: string; ko: string; en: string }
export const REGIONS: readonly RegionInfo[]; export const HOME_REGION: string;
export function isRegion(code: string): boolean; export function regionByShort(short: string): RegionInfo | undefined;

// types.ts
export type SeriesPoint = [epochSec: number, value: number];
export type Interruption = 0 | 1 | 2 | 3 | 4;                       // Spot Advisor range index
export const INTERRUPTION_LABELS: readonly ['<5%', '5-10%', '10-15%', '15-20%', '>20%'];
export interface GpuSpec { name: string; maker: string; count: number; memMiBEach: number; memMiBTotal: number }
export interface InstanceSpec { type: string; family: string; size: string; vcpu: number; memMiB: number;
  arch: Array<'arm64' | 'x86_64'>; gpu: GpuSpec | null }
export interface RegionCatalog { azs: Record<string, string>;         // azId -> az name
  offerings: Record<string, string[]>;                                // type -> azIds
  onDemand: Record<string, number> }                                  // type -> USD per hour
export interface InstanceCatalog { builtAt: number; specs: Record<string, InstanceSpec>; regions: Record<string, RegionCatalog> }
export type ScoreState = 'active' | 'pending' | 'skipped';
export type ScoreSkipReason = 'fewer-than-3-sizes' | 'limit';
export interface ScoreConfigInfo { kind: 'type' | 'family'; types: string[]; state: ScoreState; reason: ScoreSkipReason | null }
export interface AzStatus { az: string; azId: string; spot: number | null; spotAt: number | null;   // spotAt: price change time
  score: number | null; scoreAt: number | null }                                                     // scoreAt: last collected time
export interface TypeStatus { type: string; od: number | null; interruption: Interruption | null;
  scoreConfigId: string | null; azs: AzStatus[] }
export interface RegionSnapshot { region: string; builtAt: number; pricesAt: number | null; scoresAt: number | null;
  advisorAt: number | null; catalogAt: number; scoreConfigs: Record<string, ScoreConfigInfo>; types: TypeStatus[] }

// instance.ts
export function parseType(type: string): { family: string; size: string };
export function sizeRank(size: string): number;        // nano 0, micro 1, small 2, medium 3, large 4, xlarge 5, Nxlarge 5+N, metal 1000, metal-NNxl 1000+NN
export function isGpuType(spec: Pick<InstanceSpec, 'family' | 'gpu'>): boolean;   // gpu != null || /^[pg]\d/.test(family)
export function scoreConfigIdFor(spec: Pick<InstanceSpec, 'type' | 'family' | 'gpu'>): string;      // 't:<type>' | 'f:<family>'

// status.ts
export function savingsPct(od: number | null, spot: number | null): number | null;   // Math.round((1 - spot/od) * 100)
export interface RegionSummary { minSpot: number | null; minAz: string | null; minAzId: string | null; minSpotAt: number | null;
  savingsPct: number | null; score: number | null; scoreAt: number | null;             // score: max over AZs
  scoreKind: 'type' | 'family' | null; scoreState: ScoreState | null; scoreReason: ScoreSkipReason | null;
  scoreBasis: string[]; interruption: Interruption | null }
export function summarize(t: TypeStatus, scoreConfigs: RegionSnapshot['scoreConfigs']): RegionSummary;

// series.ts
export function dayKey(epochSec: number): string;                                     // UTC 'YYYY-MM-DD'
export function reduceSeries(points: SeriesPoint[], maxPoints: number): SeriesPoint[]; // last value per equal-width bucket

// format.ts
export function formatUsd(v: number | null): string;      // >=100: 1 decimal, >=10: 2, >=1: 3, else 4; null -> '-'
export function formatGiB(memMiB: number): string;        // up to 1 decimal, no trailing .0
export function formatGpu(g: GpuSpec | null): string;
```

- [ ] **Step 1: 테스트 작성**

```ts
// instance.test.ts
expect(parseType('m7g.2xlarge')).toEqual({ family: 'm7g', size: '2xlarge' });
expect(parseType('u-12tb1.112xlarge')).toEqual({ family: 'u-12tb1', size: '112xlarge' });
const order = ['nano','micro','small','medium','large','xlarge','2xlarge','12xlarge','48xlarge','metal','metal-48xl'];
expect([...order].reverse().sort((a, b) => sizeRank(a) - sizeRank(b))).toEqual(order);
expect(isGpuType({ family: 'g6e', gpu: null })).toBe(true);
expect(isGpuType({ family: 'gr6', gpu: null })).toBe(false);
expect(isGpuType({ family: 'm7g', gpu: null })).toBe(false);
expect(scoreConfigIdFor({ type: 'g6e.4xlarge', family: 'g6e', gpu: null })).toBe('t:g6e.4xlarge');
expect(scoreConfigIdFor({ type: 'm7g.large', family: 'm7g', gpu: null })).toBe('f:m7g');

// status.test.ts
expect(savingsPct(0.077, 0.028)).toBe(64);
expect(savingsPct(null, 0.028)).toBeNull(); expect(savingsPct(0.077, null)).toBeNull(); expect(savingsPct(0, 0.028)).toBeNull();
expect(savingsPct(1, 1.05)).toBe(-5);
// summarize: azs a(spot 1.5, score 3), b(spot 1.2, score 9), c(spot null, score null), od 3.0, config kind 'type' active
//   -> { minSpot: 1.2, minAz: 'b', savingsPct: 60, score: 9, scoreKind: 'type', scoreState: 'active' }
// summarize: every az spot null -> minSpot null, minAz null, savingsPct null
// summarize: scoreConfigId null -> scoreKind null, scoreState null, score null
// summarize: config state 'skipped', reason 'limit' -> score null, scoreState 'skipped', scoreReason 'limit'
// summarize: family config -> scoreBasis equals the config's types

// series.test.ts
expect(dayKey(1797724799)).toBe('2026-12-19'); expect(dayKey(1797724800)).toBe('2026-12-20');
expect(reduceSeries(pts(5000), 2000).length).toBeLessThanOrEqual(2000);
expect(reduceSeries(pts(5000), 2000).at(-1)).toEqual(pts(5000).at(-1));   // the last point is kept
expect(reduceSeries(pts(10), 2000)).toEqual(pts(10)); expect(reduceSeries([], 2000)).toEqual([]);

// format.test.ts
expect(formatUsd(1.226)).toBe('1.226'); expect(formatUsd(0.0283)).toBe('0.0283'); expect(formatUsd(37.3777)).toBe('37.38');
expect(formatUsd(null)).toBe('-'); expect(formatGiB(131072)).toBe('128'); expect(formatGiB(512)).toBe('0.5');
expect(formatGpu({ name: 'L40S', maker: 'NVIDIA', count: 1, memMiBEach: 45776, memMiBTotal: 45776 })).toBe('L40S x1, 44.7 GiB');
expect(formatGpu(null)).toBe('-');

// regions.test.ts
expect(REGIONS.map(r => r.code)).toEqual(['us-east-1','us-west-2','ap-northeast-1','ap-northeast-2']);
expect(HOME_REGION).toBe('ap-northeast-2'); expect(isRegion('eu-west-1')).toBe(false);
```

- [ ] **Step 2: 실행해 실패 확인.** `npx vitest run --project shared`
- [ ] **Step 3: 구현.** 위 서명대로 작성한다. `regions.ts`는 `regions.json`을 가져와 내보내기만 한다.
- [ ] **Step 4: 통과 확인.** `npx vitest run --project shared`, 이어서 `npm run check`

### Task 4: store: 저장 인터페이스와 구현

**Files:**
- Create: `packages/store/src/{types,keys,gzip,memory,file,dynamo,s3,index}.ts`
- Test: `packages/store/src/{contract,keys,dynamo,s3}.test.ts`

**Interfaces:**
- Consumes: 작업 3의 `SeriesPoint`
- Produces:

```ts
export type ObjectResult = { status: 'ok'; body: Buffer; etag: string; metadata: Record<string, string> }
  | { status: 'not-modified' } | { status: 'missing' };
export interface ObjectStore {
  get(key: string, opts?: { ifNoneMatch?: string }): Promise<ObjectResult>;
  put(key: string, body: Buffer, meta: { contentType: string; contentEncoding?: 'gzip'; metadata?: Record<string, string> }): Promise<{ etag: string }>;
}
export interface DayItem { pk: string; day: string; points: SeriesPoint[] }
export interface TableStore {
  appendPoints(pk: string, day: string, points: SeriesPoint[]): Promise<void>;   // list_append, creates the item
  putDays(items: DayItem[]): Promise<void>;                                      // overwrite, batches of 25
  queryDays(pk: string, fromDay: string, toDay: string): Promise<DayItem[]>;     // inclusive, ascending
  getItem<T extends object>(pk: string, sk: string): Promise<T | null>;
  putItem(pk: string, sk: string, attrs: object): Promise<void>;
  queryItems<T extends object>(pk: string, skPrefix?: string): Promise<Array<T & { sk: string }>>;
}
export async function readJsonGz<T>(store: ObjectStore, key: string): Promise<T | null>;       // null when missing
export async function writeJsonGz(store: ObjectStore, key: string, value: unknown, metadata?: Record<string, string>): Promise<{ etag: string }>;

// keys.ts
export const priceSeriesPk = (region: string, type: string, az: string) => `P#${region}#${type}#${az}`;
export const scoreSeriesPk = (region: string, configId: string, azId: string) => `S#${region}#${configId}#${azId}`;
export const PK_COLLECT = 'M#collect'; export const PK_SCORE_CONFIG = 'C#score'; export const SK_ROLLOUT = 'scores#rollout';
export const collectSk = (job: string, region: string) => `${job}#${region}`;
export const scoreConfigSk = (region: string, configId: string) => `${region}#${configId}`;
export const snapshotKey = (region: string) => `snapshots/${region}.json.gz`;
export const pricesLayerKey = (region: string) => `state/prices/${region}.json.gz`;
export const scoresLayerKey = (region: string) => `state/scores/${region}.json.gz`;
export const ADVISOR_LAYER_KEY = 'state/advisor.json.gz'; export const INSTANCE_CATALOG_KEY = 'catalog/instances.json.gz';
export const advisorHistoryKey = (day: string) => `advisor/history/${day}.json.gz`;

export class MemoryObjectStore implements ObjectStore {}        export class FileObjectStore implements ObjectStore { constructor(dir: string) }
export class MemoryTableStore implements TableStore { static load(path: string): MemoryTableStore; save(path: string): void }
export class S3ObjectStore implements ObjectStore { constructor(client: S3Client, bucket: string) }
export class DynamoTableStore implements TableStore { constructor(client: DynamoDBDocumentClient, table: string) }
```

- [ ] **Step 1: 테스트 작성**

`contract.test.ts`는 같은 테스트를 `MemoryObjectStore`, `FileObjectStore`(임시 폴더), `MemoryTableStore`에 실행한다.

```ts
// ObjectStore contract
expect(await s.get('a')).toEqual({ status: 'missing' });
const { etag } = await s.put('a', buf, { contentType: 'application/json', contentEncoding: 'gzip', metadata: { 'built-at': '1' } });
expect(await s.get('a')).toMatchObject({ status: 'ok', etag, metadata: { 'built-at': '1' } });
expect(await s.get('a', { ifNoneMatch: etag })).toEqual({ status: 'not-modified' });
// a second put with different bytes returns a different etag
// writeJsonGz then readJsonGz returns the same value; readJsonGz on a missing key returns null

// TableStore contract
await t.appendPoints('P#x', '2026-12-19', [[10, 1.5]]); await t.appendPoints('P#x', '2026-12-19', [[20, 1.6]]);
expect(await t.queryDays('P#x', '2026-12-19', '2026-12-19')).toEqual([{ pk: 'P#x', day: '2026-12-19', points: [[10, 1.5], [20, 1.6]] }]);
// putDays overwrites an existing day item; queryDays is inclusive on both ends and ascending by day
// queryDays for a pk with no items returns []
// putItem then getItem returns the attrs; getItem on a missing item returns null
// queryItems('C#score', 'us-east-1#') returns only items whose sk starts with the prefix
// MemoryTableStore.save then load returns the same data
```

`dynamo.test.ts`와 `s3.test.ts`는 `aws-sdk-client-mock`으로 명령 입력을 확인한다.

```ts
// appendPoints sends UpdateCommand with UpdateExpression 'SET pts = list_append(if_not_exists(pts, :e), :p)'
// putDays with 60 items sends 3 BatchWriteCommand calls (25, 25, 10)
// putDays retries UnprocessedItems until none remain, and throws after 5 attempts
// queryDays sends KeyConditionExpression 'pk = :pk AND sk BETWEEN :a AND :b' and follows LastEvaluatedKey
// S3 get with ifNoneMatch maps a 304 (name 'NotModified' or $metadata.httpStatusCode 304) to { status: 'not-modified' }
// S3 get maps NoSuchKey to { status: 'missing' }; any other error is thrown
// S3 put sends ContentType, ContentEncoding and Metadata
```

- [ ] **Step 2: 실행해 실패 확인.** `npx vitest run --project store`
- [ ] **Step 3: 구현.** 위 서명대로 작성한다. `FileObjectStore`의 ETag는 내용의 SHA-256 앞 16자이고 메타데이터는 `<key>.meta.json`에 둔다. `DynamoTableStore`의 시계열 항목 정렬 키는 `sk`에 날짜를 쓴다.
- [ ] **Step 4: 통과 확인.** `npx vitest run --project store`, 이어서 `npm run check`

### Task 5: collector 실행 틀, AWS 래퍼, catalog 작업

**Files:**
- Create: `packages/collector/src/{cli,deps,runJob}.ts`, `packages/collector/src/aws/{ec2,pricing}.ts`, `packages/collector/src/jobs/catalog.ts`
- Create: `scripts/record-fixtures.sh`, `fixtures/ec2/*.json`, `fixtures/pricing/get-products.json`
- Test: `packages/collector/src/{runJob,jobs/catalog}.test.ts`

**Interfaces:**
- Consumes: 작업 3의 타입, 작업 4의 `ObjectStore`, `TableStore`, 키 함수
- Produces:

```ts
// deps.ts
export interface SpotPriceRecord { type: string; az: string; ts: number; price: number }
export interface Ec2Api {
  spotPriceHistory(region: string, args: { startTime: Date; endTime?: Date; instanceTypes?: string[] }): AsyncIterable<SpotPriceRecord[]>;  // one array per page, Linux/UNIX
  placementScores(region: string, instanceTypes: string[]): Promise<Array<{ azId: string; score: number }>>;  // RegionNames [region], TargetCapacity 1, units, SingleAvailabilityZone
  instanceTypes(region: string): Promise<InstanceSpec[]>;              // filter supported-usage-class = spot
  offerings(region: string): Promise<Array<{ type: string; azId: string }>>;
  zones(region: string): Promise<Array<{ azId: string; az: string }>>;
}
export interface PricingApi { onDemandLinux(region: string): Promise<Record<string, number>> }
export interface Deps { ec2: Ec2Api; pricing: PricingApi; objects: ObjectStore; table: TableStore;
  fetchJson(url: string): Promise<unknown>; now(): number; log(line: object): void; regions: string[] }
export function liveDeps(env: NodeJS.ProcessEnv): Deps;                // S3 + DynamoDB when BUCKET_NAME and TABLE_NAME are set
export function localDeps(dataDir: string): Deps & { flush(): void };  // FileObjectStore + MemoryTableStore, live EC2 reads

// runJob.ts
export type JobName = 'catalog' | 'prices' | 'backfill' | 'advisor' | 'scores';
export interface JobResult { count: number }
export async function runPerRegion(deps: Deps, job: JobName, fn: (region: string) => Promise<JobResult>): Promise<{ failed: string[] }>;
export async function runOnce(deps: Deps, job: JobName, fn: () => Promise<JobResult>): Promise<{ failed: string[] }>;   // region 'all'

// aws/ec2.ts
export function toInstanceSpec(raw: InstanceTypeInfo): InstanceSpec;
// aws/pricing.ts
export function parseOnDemandPrice(priceListItem: string): { type: string; usdPerHour: number } | null;
// jobs/catalog.ts
export async function runCatalog(deps: Deps): Promise<JobResult>;      // writes INSTANCE_CATALOG_KEY
```

CLI는 `node packages/collector/dist/cli.js <catalog|prices|backfill|advisor|scores> [--data-dir <폴더>]`이다. `--data-dir`이 있으면 `localDeps`를 쓴다. 실패한 리전이 하나라도 있으면 종료 코드 1이다.

- [ ] **Step 1: 응답 예시 저장.** `scripts/record-fixtures.sh`를 작성하고 실행한다. 조회 명령만 쓴다. 대상 타입은 `m7g.medium m7g.large m7g.xlarge m7g.2xlarge c6g.large t4g.nano g6e.4xlarge g5.12xlarge p5.48xlarge g7e.2xlarge`, 대상 리전은 `ap-northeast-2`와 `us-east-1`이다. `describe-instance-types`, `describe-instance-type-offerings --location-type availability-zone-id`, `describe-availability-zones`, `describe-spot-price-history`(최근 2일), `pricing get-products`(us-east-1 엔드포인트, 필터 `regionCode`, `operatingSystem=Linux`, `tenancy=Shared`, `preInstalledSw=NA`, `capacitystatus=Used`, `marketoption=OnDemand`, 대상 타입 2개), Spot Advisor JSON(jq로 대상 타입과 두 리전만 남긴다)을 저장한다. `regionCode` 필터가 결과를 반환하는지 여기서 확인한다.
- [ ] **Step 2: 테스트 작성**

```ts
// jobs/catalog.test.ts (fixtures)
expect(toInstanceSpec(fx('g6e.4xlarge'))).toEqual({ type: 'g6e.4xlarge', family: 'g6e', size: '4xlarge', vcpu: 16, memMiB: 131072,
  arch: ['x86_64'], gpu: { name: 'L40S', maker: 'NVIDIA', count: 1, memMiBEach: 45776, memMiBTotal: 45776 } });
expect(toInstanceSpec(fx('p5.48xlarge')).gpu).toMatchObject({ name: 'H100', count: 8, memMiBEach: 81920, memMiBTotal: 655360 });
expect(toInstanceSpec(fx('g5.12xlarge')).gpu).toMatchObject({ name: 'A10G', count: 4, memMiBEach: 22888, memMiBTotal: 91552 });
expect(toInstanceSpec(fx('m7g.large'))).toMatchObject({ vcpu: 2, memMiB: 8192, arch: ['arm64'], gpu: null });
expect(parseOnDemandPrice(fxPrice('c6g.large'))).toEqual({ type: 'c6g.large', usdPerHour: 0.077 });
expect(parseOnDemandPrice('{"product":{}}')).toBeNull();
// runCatalog with a fake Ec2Api: catalog.regions['ap-northeast-2'].azs maps every azId to its name
// runCatalog: a type offered in no AZ of a region is absent from that region's offerings
// runCatalog: when pricing fails for one region, that region keeps the onDemand map of the previous catalog and the job reports it as failed
// runCatalog: when ec2 fails for one region, the previous RegionCatalog of that region is kept and the other regions are replaced

// runJob.test.ts
// runPerRegion: fn throwing for 'us-west-2' -> failed ['us-west-2']; the other three regions get okAt = now and count
// runPerRegion: the failing region's item keeps its previous okAt and gets errAt = now and err (name: message, 300 chars at most)
// runPerRegion runs the regions concurrently and never throws
```

- [ ] **Step 3: 실행해 실패 확인.** `npx vitest run --project collector`
- [ ] **Step 4: 구현.** `aws/ec2.ts`는 리전별 `EC2Client`(재시도 모드 `adaptive`, 최대 5회)를 만들고 페이지를 끝까지 읽는다. `placementScores`는 `HOME_REGION` 엔드포인트를 쓴다. Price List API 클라이언트의 리전은 `us-east-1`이다.
- [ ] **Step 5: 통과 확인과 로컬 실행.** `npx vitest run --project collector`. 이어서 `npm run build && node packages/collector/dist/cli.js catalog --data-dir .local-data`, 기대 결과: 리전 4개의 타입 수가 800~1,400개로 출력되고 `.local-data/catalog/instances.json.gz`가 생긴다. `npm run check`

### Task 6: prices 작업과 첫 적재

**Files:**
- Create: `packages/collector/src/jobs/{prices,backfill}.ts`, `packages/collector/src/layers.ts`
- Test: `packages/collector/src/jobs/{prices,backfill}.test.ts`

**Interfaces:**
- Produces:

```ts
// layers.ts
export interface PricesLayer { region: string; updatedAt: number; latest: Record<string, Record<string, SeriesPoint>> }   // type -> az -> [changedAt, usd]
export interface ScoresLayer { region: string; updatedAt: number; latest: Record<string, Record<string, SeriesPoint>> }   // configId -> azId -> [collectedAt, score]
export interface AdvisorLayer { fetchedAt: number; regions: Record<string, Record<string, { r: Interruption; s: number }>> }
// jobs/prices.ts
export function diffPrices(latest: PricesLayer['latest'], records: SpotPriceRecord[]):
  { latest: PricesLayer['latest']; points: Map<string, SeriesPoint[]> };   // key `${type}|${az}`, ascending by time
export async function runPrices(deps: Deps, region: string): Promise<JobResult>;     // count = new points
// jobs/backfill.ts
export async function runBackfill(deps: Deps, region: string, opts?: { days?: number; chunkTypes?: number }): Promise<JobResult>;  // 90, 40
```

`runPrices`는 `startTime = now - 3600초`로 요청한다. 이 API는 시작 시각에 적용 중이던 가격도 반환하므로 매 실행이 모든 타입과 AZ의 현재 가격을 받는다. 새 지점인지는 `latest`의 변경 시각보다 뒤인지로 판단하고 별도 커서는 두지 않는다. 실행 끝에 `state/prices/<region>.json.gz`를 쓰고 작업 9의 `writeSnapshot`을 호출한다(작업 9 전에는 호출 자리를 비워 둔다).

`runBackfill`은 카탈로그의 타입을 40개씩 묶어 90일치를 요청하고 묶음마다 `putDays`로 덮어쓴다. 끝나면 가격 최신 값 파일을 쓴다. 덮어쓰기이므로 다시 실행해도 결과가 같다. prices CronJob이 멈춘 상태에서만 실행한다(작업 19의 `deploy.sh backfill`이 보장한다).

- [ ] **Step 1: 테스트 작성**

```ts
// prices.test.ts
// diffPrices: a record newer than latest -> one point and latest updated; the same record again -> no point
// diffPrices: two records for one series arriving out of order -> points ascending, latest = the newer
// diffPrices: a record older than latest -> ignored
// diffPrices: price '1.226000' from the fixture -> 1.226 (number)
// runPrices: no layer yet -> every record becomes latest; points are appended under dayKey(ts)
// runPrices: records at 1797724799 and 1797724800 for one series go to days '2026-12-19' and '2026-12-20'
// runPrices: a type that is not in the catalog is still stored in the layer and the series (Review Focus 5)
// runPrices: ec2 throwing mid-pagination -> nothing is written for that region, the previous layer stays (Review Focus 2)
// runPrices: layer.updatedAt = now even when no price changed

// backfill.test.ts
// runBackfill: 85 types with chunkTypes 40 -> 3 spotPriceHistory calls with instanceTypes of 40, 40, 5
// runBackfill: writes one day item per series per day that has points, each sorted ascending
// runBackfill: running it twice leaves the table and the layer identical (Review Focus 5)
// runBackfill: the layer's latest equals the newest point of each series
```

- [ ] **Step 2: 실행해 실패 확인.** `npx vitest run --project collector`
- [ ] **Step 3: 구현.** 위 서명과 설명대로 작성한다.
- [ ] **Step 4: 통과 확인과 로컬 실행.** 테스트 통과 뒤 `node packages/collector/dist/cli.js prices --data-dir .local-data`를 두 번 실행한다. 기대 결과: 첫 실행은 리전마다 수천 건, 두 번째 실행은 0건에 가까운 수가 출력된다. `npm run check`

### Task 7: advisor 작업

**Files:**
- Create: `packages/collector/src/jobs/advisor.ts`
- Test: `packages/collector/src/jobs/advisor.test.ts`

**Interfaces:**
- Produces: `export const ADVISOR_URL = 'https://spot-bid-advisor.s3.amazonaws.com/spot-advisor-data.json'`, `export function parseAdvisor(raw: unknown, regions: string[], now: number): AdvisorLayer`, `export async function runAdvisor(deps: Deps): Promise<JobResult>`

- [ ] **Step 1: 테스트 작성**

```ts
// parseAdvisor(fixture): regions['us-east-1']['g6e.4xlarge'] equals { r, s } of spot_advisor['us-east-1'].Linux['g6e.4xlarge']
// parseAdvisor: Windows values and regions outside the list are dropped
// parseAdvisor: raw without spot_advisor, or r outside 0..4 -> throws 'advisor: unexpected format'
// runAdvisor: first run writes ADVISOR_LAYER_KEY and advisorHistoryKey(today)
// runAdvisor: same content on the next run -> the layer's fetchedAt is updated, no new history object
// runAdvisor: changed content -> a history object for that day
// runAdvisor: fetchJson throwing -> the previous layer stays, status has err
```

- [ ] **Step 2: 실행해 실패 확인.** `npx vitest run --project collector`
- [ ] **Step 3: 구현.** 내용이 같은지는 `regions` 부분의 SHA-256으로 비교한다. 응답은 zod 스키마로 검증한다.
- [ ] **Step 4: 통과 확인과 로컬 실행.** 테스트 통과 뒤 `node packages/collector/dist/cli.js advisor --data-dir .local-data`. `npm run check`

### Task 8: scores 작업

요청은 리전마다 따로 한다(설계 문서 5.1, 2026-12-19 수정). 요청 구성은 `configId`와 리전의 조합이다.

**Files:**
- Create: `packages/collector/src/scoreConfigs.ts`, `packages/collector/src/jobs/scores.ts`
- Test: `packages/collector/src/{scoreConfigs,jobs/scores}.test.ts`

**Interfaces:**
- Produces:

```ts
// scoreConfigs.ts
export interface ScoreConfig { region: string; id: string; kind: 'type' | 'family'; types: string[]; gpuMemMiB: number }
export interface ScoreConfigState { kind: 'type' | 'family'; types: string[]; state: ScoreState; reason: ScoreSkipReason | null;
  firstOkAt: number | null; lastOkAt: number | null; lastErrAt: number | null; lastErr: string | null }
export interface Rollout { intervalSec: number; lastRunAt: number | null; lastLimitErrAt: number | null;
  newDay: string | null; newCount: number; gpuAllActiveAt: number | null; maxActive: number | null }
export interface ScoreOpts { newPerRun: number; newPerDay: number; gateSec: number; baseIntervalSec: number; maxIntervalSec: number; spacingMs: number }
export const DEFAULT_SCORE_OPTS: ScoreOpts;   // 40, 200, 86400, 1800, 21600, 300 (env SCORE_NEW_PER_RUN, SCORE_NEW_PER_DAY, ...)
export function buildScoreConfigs(catalog: InstanceCatalog, servable?: Set<string>): ScoreConfig[];   // sorted by priority
export function planScoreRun(configs: ScoreConfig[], states: Map<string, ScoreConfigState>, rollout: Rollout, now: number, opts: ScoreOpts):
  { run: boolean; request: ScoreConfig[]; activate: string[]; skip: Array<{ key: string; reason: ScoreSkipReason }> };   // key `${region}#${id}`
export function classifyScoreError(err: unknown): 'limit' | 'throttle' | 'other';
export function nextRollout(rollout: Rollout, outcome: { now: number; limitOnNew: boolean; limitOnUsed: boolean; okCount: number; allGpuActive: boolean }, opts: ScoreOpts): Rollout;
// jobs/scores.ts
export async function runScores(deps: Deps, opts?: ScoreOpts): Promise<JobResult>;    // count = AZ scores collected
```

규칙은 다음과 같다.

- **구성.** GPU 타입(`isGpuType`)은 타입과 리전마다 `t:<type>` 하나다. 일반 계열은 계열과 리전마다 `f:<family>` 하나이고 그 리전에서 제공되는 크기 중 `sizeRank`가 작은 3개를 지정한다. 크기가 3개 미만인 계열은 `skipped`, 사유 `fewer-than-3-sizes`다.
- **우선순위.** GPU 구성이 일반 계열보다 먼저다. GPU 안에서는 `servable`에 있는 타입, GPU 메모리 합계가 작은 타입, 타입 이름 순서다. 계획 1은 `servable`을 비워 두고 계획 2가 모델 카탈로그로 채운다. 일반 계열은 계열 이름 순서이고 리전을 번갈아 배치한다.
- **단계적 추가.** 새 구성은 한 번 실행에 최대 40개, UTC 하루에 최대 200개를 `active`로 바꾼다. 일반 계열은 모든 GPU 구성이 `active`가 된 뒤 한도 오류 없이 24시간이 지나야 추가를 시작한다. 한 번도 성공하지 않은 구성에서 한도 오류를 받으면 그 실행의 추가를 멈추고 24시간 뒤에 다시 시작한다.
- **주기.** CronJob은 30분마다 실행되고 `now - lastRunAt < intervalSec`이면 요청 없이 끝난다. 성공한 적이 있는 구성에서 한도 오류를 받으면 `intervalSec`을 두 배로 늘린다(상한 21,600초). 한도 오류 없이 24시간이 지나면 절반으로 줄인다(하한 1,800초).
- **수집 안 함.** `intervalSec`이 상한인데도 성공한 적이 있는 구성에서 한도 오류를 받으면 그 실행에서 성공한 수를 `maxActive`로 기록하고 우선순위가 낮은 구성부터 `skipped`, 사유 `limit`으로 바꾼다.
- **오류 구분.** `RequestLimitExceeded`, `Throttling`, `ThrottlingException`은 `throttle`이다. 그 밖에 이름이나 메시지가 `/limit|exceed/i`에 맞는 4xx는 `limit`이고 나머지는 `other`다. 한도 오류의 정확한 코드는 문서에서 찾지 못했다. Step 5에서 실제 오류를 받으면 그 이름으로 고친다.
- **기록.** AZ 점수는 값이 이전과 다르거나 UTC 날짜가 바뀐 뒤 첫 실행일 때만 시계열에 추가한다. 최신 값 파일의 시각은 매번 수집 시각으로 갱신한다.

- [ ] **Step 1: 테스트 작성**

```ts
// scoreConfigs.test.ts
// buildScoreConfigs: g6e.4xlarge offered in 2 regions -> 2 configs { id: 't:g6e.4xlarge', kind: 'type', types: ['g6e.4xlarge'] }
// buildScoreConfigs: m7g with medium, large, xlarge, 2xlarge, metal -> { id: 'f:m7g', types: ['m7g.medium','m7g.large','m7g.xlarge'] }
// buildScoreConfigs: a region where m7g has only large, xlarge, 2xlarge -> types of that region's config are those three
// buildScoreConfigs: a family with 2 sizes in a region -> planScoreRun returns it in skip with 'fewer-than-3-sizes'
// buildScoreConfigs: order is GPU first; among GPU, gpuMemMiB ascending; a type in servable comes before one that is not
// planScoreRun: empty states -> request = first 40 GPU configs, activate has 40 keys, no family config
// planScoreRun: rollout.newDay = today, newCount = 200 -> activate is empty, request = the active configs only
// planScoreRun: all GPU active, gpuAllActiveAt = now - 86399 -> no family activated; at now - 86400 -> families activated
// planScoreRun: lastLimitErrAt = now - 3600 -> activate is empty
// planScoreRun: lastRunAt = now - 1700, intervalSec 1800 -> run false; at now - 1800 -> run true
// planScoreRun: maxActive 100 with 235 active -> the 135 lowest-priority configs are in skip with 'limit'
// classifyScoreError: { name: 'RequestLimitExceeded' } -> 'throttle'; { name: 'MaxConfigLimitExceeded', $metadata: { httpStatusCode: 400 } } -> 'limit'
// classifyScoreError: { name: 'InvalidParameterValue', $metadata: { httpStatusCode: 400 } } -> 'other'; a 500 -> 'other'
// nextRollout: limitOnNew -> lastLimitErrAt = now, intervalSec unchanged
// nextRollout: limitOnUsed at 1800 -> 3600; at 21600 -> 21600 and maxActive = okCount
// nextRollout: no limit error for 86400 s at 7200 -> 3600; never below 1800

// scores.test.ts (fake Ec2Api)
// runScores: appends a point for an AZ whose score changed and none for an unchanged AZ on the same UTC day
// runScores: first run of a new UTC day appends a point for every AZ even when unchanged
// runScores: the layer's time for an unchanged AZ is the collection time of this run
// runScores: a 'limit' error on a never-succeeded config stops further new configs in this run; active configs are still requested
// runScores: a 'throttle' error is retried by the client and, if it still fails, recorded on that config only
// runScores: one region's requests all failing leaves the other regions' layers updated (Review Focus 2)
// runScores: writes the config states and the rollout item
// runScores: no catalog yet -> throws 'scores: catalog missing' and requests nothing
```

- [ ] **Step 2: 실행해 실패 확인.** `npx vitest run --project collector`
- [ ] **Step 3: 구현.** 리전 4개를 동시에 처리하고 리전 안에서는 요청 사이에 300ms를 둔다.
- [ ] **Step 4: 통과 확인.** `npx vitest run --project collector`
- [ ] **Step 5: 한 번 실제로 실행.** `node packages/collector/dist/cli.js scores --data-dir .local-data`. 기대 결과: GPU 구성 40개가 요청되고 AZ 점수가 출력된다. 한도 오류를 받으면 오류의 이름과 메시지를 `classifyScoreError`와 그 테스트에 반영한다. 30분 뒤 한 번 더 실행해 같은 구성의 반복 요청이 성공하는지 확인하고 결과를 "이후 계획" 장의 표에 쓴다. `npm run check`

### Task 9: 스냅샷 생성

**Files:**
- Create: `packages/collector/src/snapshot.ts`
- Modify: `packages/collector/src/jobs/{catalog,prices,advisor,scores}.ts`(끝에서 `writeSnapshot` 호출)
- Test: `packages/collector/src/snapshot.test.ts`

**Interfaces:**
- Produces:

```ts
export interface SnapshotInput { catalog: InstanceCatalog; prices: PricesLayer | null; scores: ScoresLayer | null;
  advisor: AdvisorLayer | null; configs: Record<string, ScoreConfigInfo> }          // configId -> info, for this region
export function buildSnapshot(region: string, input: SnapshotInput, now: number): RegionSnapshot;
export async function writeSnapshot(deps: Deps, region: string): Promise<void>;     // reads the four inputs, writes snapshotKey(region)
```

- [ ] **Step 1: 테스트 작성**

```ts
// buildSnapshot: types = the catalog's offerings of the region, sorted by type name
// buildSnapshot: an offered AZ without a price -> { spot: null, spotAt: null } (Review Focus 1)
// buildSnapshot: a price for a type or an AZ that the catalog does not have is left out and does not throw (Review Focus 5)
// buildSnapshot: no onDemand price -> od null; no advisor entry or advisor null -> interruption null
// buildSnapshot: m7g.large -> scoreConfigId 'f:m7g' when that config exists, null when it does not
// buildSnapshot: scores null -> every score null; a 'skipped' config -> score null and scoreConfigs[id].reason is set
// buildSnapshot: pricesAt, scoresAt, advisorAt, catalogAt come from the layers; a missing layer gives null
// buildSnapshot: each AZ carries both az (name) and azId from the catalog
// writeSnapshot: the object is gzip JSON with metadata 'built-at' = String(now)
// writeSnapshot: no catalog yet -> throws 'snapshot: catalog missing' and writes nothing
// every job: a failing writeSnapshot marks the job's region as failed but the job's own layer stays written
```

- [ ] **Step 2: 실행해 실패 확인.** `npx vitest run --project collector`
- [ ] **Step 3: 구현.** `buildSnapshot`은 입출력 호출이 없는 함수다. 각 작업은 자기 파일을 쓴 뒤 `writeSnapshot`을 호출한다.
- [ ] **Step 4: 통과 확인과 로컬 실행.** 테스트 통과 뒤 `catalog`, `prices`, `advisor`를 `--data-dir .local-data`로 다시 실행한다. 기대 결과: `.local-data/snapshots/`에 리전 4개의 파일이 생기고 `zcat .local-data/snapshots/ap-northeast-2.json.gz | jq '.types | length'`가 800 안팎이다. `npm run check`

### Task 10: API 기반: 설정, 로그인, 응답 헤더, 정적 파일

**Files:**
- Create: `packages/api/src/{config,auth,app,server}.ts`, `packages/api/src/plugins/{session,headers,static}.ts`, `packages/api/src/routes/{health,auth,me}.ts`
- Test: `packages/api/src/{config,auth,app}.test.ts`

**Interfaces:**
- Produces:

```ts
// config.ts  env: PORT(8080) AWS_REGION TABLE_NAME BUCKET_NAME COGNITO_DOMAIN COGNITO_CLIENT_ID COGNITO_USER_POOL_ID
//            COOKIE_KEY_SECRET_ID PUBLIC_BASE_URL STATIC_DIR DATA_DIR DEV_AUTH NODE_ENV
export interface Config { port: number; region: string; tableName: string | null; bucketName: string | null; dataDir: string | null;
  cognito: { domain: string; clientId: string; userPoolId: string } | null; cookieKeySecretId: string | null;
  publicBaseUrl: string; staticDir: string; devAuth: boolean }
export function loadConfig(env: NodeJS.ProcessEnv): Config;    // throws when NODE_ENV=production and DEV_AUTH is set, or a required value is missing
// auth.ts  (port of apps/cma/web/auth.js)
export class AuthError extends Error {}
export function signCookie(payload: object, key: Buffer): string;
export function verifyCookie(value: string, key: Buffer, nowMs: number): { sub: string; email: string; exp: number } | null;
export function createIdTokenVerifier(o: { region: string; userPoolId: string; clientId: string; jwks?: unknown }): (token: string) => Promise<{ sub: string; email: string }>;
export function createAuth(o: { config: Config; cookieKey: Buffer; fetchImpl?: typeof fetch; verifyIdToken: (t: string) => Promise<{ sub: string; email: string }>; now?: () => number }):
  { loginUrl(state: string, challenge: string): string; exchange(code: string, verifier: string): Promise<{ sub: string; email: string }>; logoutUrl(): string };
// app.ts
export interface AppDeps { config: Config; objects: ObjectStore; table: TableStore; cookieKey: Buffer; now(): number;
  verifyIdToken?: (t: string) => Promise<{ sub: string; email: string }>; fetchImpl?: typeof fetch }
export async function buildApp(deps: AppDeps): Promise<FastifyInstance>;     // request.user: { sub, email } on authenticated routes
```

세션 쿠키 이름은 `sm_session`, 속성은 `HttpOnly; Secure; SameSite=Lax; Path=/`, 유효 시간은 12시간이다. `DATA_DIR`이 있으면 `FileObjectStore`와 `MemoryTableStore.load`를 쓰고 없으면 S3와 DynamoDB를 쓴다. `DEV_AUTH=1`이면 모든 요청의 사용자를 `{ sub: 'dev', email: 'dev@local' }`로 둔다.

응답 헤더는 다음 값으로 고정한다. `ztd-charts`가 `<style id="ztd-base">`를 삽입하므로 스타일에만 `'unsafe-inline'`을 허용한다.

```
Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; worker-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'
X-Content-Type-Options: nosniff
Referrer-Policy: same-origin
```

- [ ] **Step 1: 테스트 작성** (`app.inject` 사용)

```ts
// GET /healthz without a cookie -> 200 { ok: true }
// GET /api/me without a cookie -> 401 { error: 'unauthorized' }, content-type application/json
// GET /api/me with a valid cookie -> 200 { sub, email }
// GET /api/me with a tampered cookie, or one whose exp has passed -> 401
// GET /auth/login -> 302 to https://<COGNITO_DOMAIN>/oauth2/authorize with response_type=code, code_challenge_method=S256, a state and a redirect_uri of <PUBLIC_BASE_URL>/auth/callback
// GET /auth/callback with a state that differs from the state cookie -> 400
// GET /auth/callback with a valid code (fetchImpl and verifyIdToken faked) -> 302 to '/', Set-Cookie sm_session with HttpOnly, Secure, SameSite=Lax
// GET /auth/logout -> clears sm_session and redirects to the Cognito logout URL
// every response carries the three headers above with exactly those values
// GET /gpu (unknown path, Accept: text/html) -> 200 index.html, Cache-Control no-cache
// GET /api/nope -> 404 { error: 'not-found' } (never index.html)
// GET /assets/x.js (present in STATIC_DIR) -> Cache-Control 'public, max-age=31536000, immutable'; sw.js and manifest.webmanifest -> no-cache
// loadConfig({ NODE_ENV: 'production', DEV_AUTH: '1', ... }) throws; DEV_AUTH with NODE_ENV unset -> devAuth true
// verifyCookie(signCookie(p, key), otherKey, now) -> null
```

- [ ] **Step 2: 실행해 실패 확인.** `npx vitest run --project api`
- [ ] **Step 3: 구현.** `apps/cma/web/auth.js`를 TypeScript로 옮긴다. 쿠키 서명 키는 시작할 때 Secrets Manager에서 한 번 읽는다(`DATA_DIR` 모드에서는 임의 키). 의존성은 `fastify`, `@fastify/static`, `@fastify/cookie`, `jose`, `zod`다.
- [ ] **Step 4: 통과 확인.** `npx vitest run --project api`, 이어서 `npm run check`

### Task 11: API 데이터 경로

**Files:**
- Create: `packages/api/src/data/{objectCache,series,status}.ts`, `packages/api/src/routes/{snapshot,catalog,series,status}.ts`
- Test: `packages/api/src/{data/objectCache,routes/data}.test.ts`

**Interfaces:**
- Consumes: 작업 4의 저장 인터페이스와 키, 작업 8의 `ScoreConfigState`, `Rollout`
- Produces:

```ts
// data/objectCache.ts
export interface CachedObject { body: Buffer; etag: string; metadata: Record<string, string>; fetchedAt: number }
export class ObjectCache { constructor(store: ObjectStore, keys: string[], now: () => number);
  refresh(): Promise<void>;                       // conditional get per key, never throws
  start(intervalMs?: number): void; stop(): void; // 60000
  get(key: string): CachedObject | null; lastOkAt(key: string): number | null; catalog(): InstanceCatalog | null }
// HTTP
// GET /api/snapshot/:region       -> RegionSnapshot (gzip). ETag, Cache-Control 'private, no-cache', X-Data-Age: seconds since built-at
// GET /api/catalog/instances      -> InstanceCatalog (gzip), same headers
// GET /api/series?kind=price&region=&type=&days=      -> { kind, region, type, days, series: Array<{ az: string; azId: string; points: SeriesPoint[] }> }
// GET /api/series?kind=score&region=&config=&days=    -> { kind, region, config, days, series: [...] }
// GET /api/status -> { now: number; jobs: JobStatus[]; scores: { active: number; pending: number; skipped: number; total: number;
//                      intervalSec: number; lastLimitErrAt: number | null; gpuAllActiveAt: number | null } }
export interface JobStatus { job: string; region: string; okAt: number | null; count: number | null; errAt: number | null; err: string | null; expectedIntervalSec: number }
```

`expectedIntervalSec`은 prices 600, scores `rollout.intervalSec`, advisor 21,600, catalog 86,400이다. `days`는 1~90이고 기본값은 14다. 시계열은 AZ마다 최대 2,000개로 줄인다(`reduceSeries`).

- [ ] **Step 1: 테스트 작성**

```ts
// GET /api/snapshot/ap-northeast-2 -> 200, Content-Encoding gzip, ETag = the store's etag, body gunzips to the stored snapshot
// same request with If-None-Match = that etag -> 304 with an empty body
// same request with Accept-Encoding: identity -> 200 plain JSON
// GET /api/snapshot/eu-west-1 -> 404 { error: 'unknown-region' }
// snapshot not in the store yet -> 503 { error: 'snapshot-not-ready' } while GET /healthz stays 200 (Review Focus 3)
// the store failing on refresh() keeps the previous body; X-Data-Age keeps growing (Review Focus 3)
// refresh() after the store's object changed -> the next GET returns the new etag
// GET /api/series?kind=price&region=ap-northeast-2&type=g6e.4xlarge&days=2 -> one entry per AZ of the catalog offering, points ascending across the two days
// GET /api/series?kind=score&region=ap-northeast-2&config=t:g6e.4xlarge -> reads scoreSeriesPk(region, config, azId)
// series: days=0, days=91, kind=x, type='../x', config='x' -> 400 { error: 'bad-request' }
// series: a type with no stored points -> 200 with series [] entries holding empty points
// series: 5,000 points in one AZ -> at most 2,000 returned, the last point kept
// GET /api/status -> one JobStatus per stored item; scores counts equal the C#score states
// every /api route without a session -> 401
```

- [ ] **Step 2: 실행해 실패 확인.** `npx vitest run --project api`
- [ ] **Step 3: 구현.** 요청 값은 zod로 검증한다. `type`은 `/^[a-z0-9-]+\.[a-z0-9-]+$/`, `config`는 `/^[tf]:[a-z0-9.-]+$/`만 허용한다.
- [ ] **Step 4: 통과 확인과 로컬 실행.** 테스트 통과 뒤 `DATA_DIR=.local-data DEV_AUTH=1 node packages/api/dist/server.js`를 실행하고 `curl -s --compressed localhost:8080/api/snapshot/ap-northeast-2 | jq '.types | length'`가 작업 9의 수와 같은지 확인한다. `npm run check`

### Task 12: 웹 기반: 디자인 토큰, 문구, 라우터, 레이아웃

**Files:**
- Create: `packages/shared/src/i18n/{ko,en,index}.ts`
- Create: `packages/web/{index.html,vite.config.ts}`, `packages/web/src/{main.tsx,App.tsx}`, `packages/web/src/app/{router,api,prefs,useResource}.ts`, `packages/web/src/styles/{tokens,base}.css`, `packages/web/src/components/{TopBar,TypeSearch,Time}.tsx`, `packages/web/src/assets/fonts/*.woff2`
- Test: `packages/shared/src/i18n/i18n.test.ts`, `packages/web/src/{styles/tokens,app/prefs,app/router,app/api}.test.ts`

**Interfaces:**
- Produces:

```ts
// shared/i18n
export type Lang = 'ko' | 'en'; export type MessageKey = keyof typeof ko;
export function translate(lang: Lang, key: MessageKey, params?: Record<string, string | number>): string;   // replaces {name}
// web/app/prefs.ts   localStorage keys 'sm.lang', 'sm.theme'
export type ThemePref = 'light' | 'dark' | 'system';
export function usePrefs(): { lang: Lang; setLang(l: Lang): void; theme: ThemePref; resolvedTheme: 'light' | 'dark'; setTheme(t: ThemePref): void; t(key: MessageKey, p?: Record<string, string | number>): string };
// web/app/router.ts  paths: '/' (현황), '/collect' (수집 상태)
export function useRoute(): { path: string; query: URLSearchParams; navigate(to: string, opts?: { replace?: boolean }): void; setQuery(patch: Record<string, string | null>, opts?: { replace?: boolean }): void };
// web/app/api.ts
export class UnauthorizedError extends Error {}
export async function getJson<T>(path: string): Promise<T>;     // 401 -> redirects to /auth/login once per page load, then throws UnauthorizedError
// web/app/useResource.ts
export function useResource<T>(path: string | null, opts?: { refreshMs?: number }): { data: T | null; error: Error | null; loadedAt: number | null; offline: boolean };
```

- [ ] **Step 1: 디자인 방향 정하기.** `frontend-design:frontend-design` 스킬을 호출해 색, 글꼴 크기 단계, 간격 단계, 표의 밀도를 정하고 `tokens.css`에 CSS 변수로 쓴다. 조건: 중립색 바탕에 강조색 하나(보라색 계열 제외), `html[data-theme="light"]`와 `html[data-theme="dark"]` 두 세트, 본문 글꼴 나눔스퀘어, 숫자 컬럼은 고정 폭 글꼴과 오른쪽 정렬, 내용 폭 최대 1,760px, 표의 행 높이 36px. 글꼴 파일은 `apps/cma/web/ui/fonts`의 `NanumSquare_acR.woff2`, `NanumSquare_acB.woff2`, `CMADeskMono-Regular.woff2`, `CMADeskMono-Bold.woff2`를 복사하고 고정 폭 글꼴은 `mono-regular.woff2`, `mono-bold.woff2`로 이름을 바꾼다.
- [ ] **Step 2: 테스트 작성**

```ts
// i18n.test.ts
expect(Object.keys(en).sort()).toEqual(Object.keys(ko).sort());
for (const v of Object.values(en)) expect(v).not.toMatch(/[\u3131-\uD79D]/);            // no Hangul in English
for (const v of Object.values(ko)) expect(v).not.toMatch(/가중치|실측|프런트엔드|오리건|—|·|→/);
for (const v of Object.values(en)) expect(v).not.toMatch(/—/);
expect(translate('ko', 'status.familyScore', { first: 'medium', last: 'xlarge' })).toBe('계열 점수(medium~xlarge 기준)');
expect(translate('en', 'status.familyScore', { first: 'medium', last: 'xlarge' })).toBe('Family score (medium to xlarge)');
expect(translate('ko', 'status.regionScoreNote')).toBe('AZ 점수에서 계산');
expect(translate('ko', 'status.scoreNotCollected')).toBe('점수 수집 안 함');
expect(translate('ko', 'offline.banner', { time: '10:20' })).toBe('오프라인, 마지막 수집 시각 10:20');
// tokens.test.ts: parse tokens.css; in both themes contrast(--text, --bg) >= 4.5, contrast(--text-muted, --bg) >= 4.5,
//   contrast(--accent, --bg) >= 4.5, contrast(--on-accent, --accent) >= 4.5, contrast(--danger, --bg) >= 4.5
// prefs.test.ts: default lang is 'ko' for navigator.language 'ko-KR', 'en' otherwise; setLang stores 'sm.lang' and sets <html lang>
// prefs.test.ts: theme 'system' follows prefers-color-scheme; setTheme('dark') sets <html data-theme="dark"> and stores 'sm.theme'
// router.test.ts: setQuery({ sort: 'iad.spot' }) changes location.search and keeps the other params; back restores the previous query
// api.test.ts: a 401 response calls location.assign('/auth/login') exactly once across three failing calls (Review Focus 4)
```

- [ ] **Step 3: 실행해 실패 확인.** `npx vitest run --project shared --project web`
- [ ] **Step 4: 구현.** 상단 줄에는 앱 이름, 화면 전환(현황, 수집 상태), 타입 검색(Ctrl+K 또는 Cmd+K), 언어 전환, 테마 전환(라이트, 다크, 시스템)을 둔다. 계획 2~4의 화면과 챗봇 버튼은 그 계획에서 추가한다. `ThemeProvider`(`ztd-charts`)에 `theme={resolvedTheme}`와 `locale={lang}`을 연결한다. 타입 검색은 카탈로그에서 타입 이름을 찾아 `?open=<type>`으로 이동한다. CSS는 토큰과 CSS Modules만 쓴다. `prefers-reduced-motion: reduce`에서는 전환 효과를 끈다.
- [ ] **Step 5: 통과 확인.** 테스트 통과, `npm run build`, `npm run check`

### Task 13: 현황 화면

**Files:**
- Create: `packages/web/src/views/status/{StatusView,FilterBar,Summary,StatusTable}.tsx`, `packages/web/src/views/status/{filters,rows}.ts`
- Test: `packages/web/src/views/status/{filters,rows}.test.ts`, `packages/web/src/views/status/StatusTable.test.tsx`

**Interfaces:**
- Consumes: 작업 3의 `summarize`, `RegionSummary`, 작업 11의 `/api/snapshot/:region`, `/api/catalog/instances`
- Produces:

```ts
// filters.ts   URL params: mode, regions (short codes, comma), family, vcpu (min-max), mem (GiB min-max), score, q, sort, dir, open
export interface Filters { mode: 'general' | 'gpu'; regions: string[]; family: string; vcpu: [number | null, number | null];
  memGiB: [number | null, number | null]; minScore: number | null; q: string; sort: string; dir: 'asc' | 'desc'; open: string | null }
export const DEFAULT_FILTERS: Filters;      // mode 'general', every region, sort 'type', dir 'asc'
export function parseFilters(q: URLSearchParams): Filters;      // invalid values fall back to the default of that field
export function filtersToQuery(f: Filters): Record<string, string | null>;   // null for values equal to the default
// rows.ts
export interface Row { spec: InstanceSpec; byRegion: Record<string, RegionSummary | null> }     // null: not offered in that region
export function buildRows(catalog: InstanceCatalog, snapshots: Record<string, RegionSnapshot>, f: Filters): Row[];
export function sortRows(rows: Row[], sort: string, dir: 'asc' | 'desc'): Row[];   // sort: 'type'|'vcpu'|'mem'|'gpu'|'<short>.spot'|'<short>.savings'|'<short>.score'|'<short>.interruption'
```

- [ ] **Step 1: 테스트 작성**

```ts
// filters.test.ts
// parseFilters(filtersToQuery(f)) equals f for a fully set f; filtersToQuery(DEFAULT_FILTERS) has only null values
// parseFilters('regions=iad,xxx&vcpu=a-b&score=99&sort=zzz&dir=up&mode=x') -> regions ['us-east-1'], the rest default (no throw)
// rows.test.ts
// buildRows: mode 'gpu' keeps only isGpuType specs; mode 'general' keeps the rest
// buildRows: family 'm7g', vcpu [2, 4], memGiB [8, null], q 'm7g.l' each narrow the rows as named
// buildRows: minScore 7 keeps a row when any selected region has score >= 7; rows with every score null are dropped
// buildRows: a type offered only in us-east-1 has byRegion['us-west-2'] = null
// sortRows('iad.spot', 'asc') and ('iad.spot', 'desc'): rows whose value is null come last in both directions (Review Focus 1)
// sortRows('type', 'asc') orders by family, then sizeRank (m7g.large before m7g.2xlarge before m7g.12xlarge)
// StatusTable.test.tsx
// 1,400 synthetic rows render fewer than 80 row elements; aria-rowcount is 1401
// a null price renders '-' and the cell text never contains 'NaN', 'undefined' or 'null' (Review Focus 1)
// a family score renders the number with the label from 'status.familyScore'; a skipped config renders 'status.scoreNotCollected'
// the region column header shows the collection time of that region's snapshot; a snapshot older than 30 minutes adds the 'status.stale' text (Review Focus 3)
// clicking a column header toggles sort and dir in the URL; pressing Enter on a focused row sets open=<type>
```

- [ ] **Step 2: 실행해 실패 확인.** `npx vitest run --project web`
- [ ] **Step 3: 구현.** 스냅샷은 선택한 리전마다 `useResource`로 60초마다 다시 받는다. 표는 `@tanstack/react-virtual`로 보이는 행만 렌더링하고 첫 컬럼을 고정한다. 폭이 900px 미만이면 리전 하나의 컬럼만 보여 주고 리전 선택으로 바꾼다. 리전 묶음의 컬럼은 최저가, 할인, 점수, 중단이고 최저가 칸에 AZ 이름을 작게 함께 쓴다. 요약 줄에는 리전별 타입 수, 점수 7 이상인 타입 수, 수집 시각을 둔다. 상태는 색과 글자를 함께 쓴다.
- [ ] **Step 4: 통과 확인.** 테스트 통과, `npm run check`

### Task 14: 타입 상세

**Files:**
- Create: `packages/web/src/views/status/detail/{DetailPanel,AzTable,PriceHistory,ScoreHistory}.tsx`, `packages/web/src/views/status/detail/chartRows.ts`
- Test: `packages/web/src/views/status/detail/{chartRows.test.ts,DetailPanel.test.tsx}`

**Interfaces:**
- Consumes: 작업 11의 `/api/series`, `ztd-charts`의 `LineChart`(`x`, `y`, `series`, `xType`, `brush`, `onBrush`, `unit`, `ariaLabel`), `ChartCard`
- Produces: `export function toChartRows(series: Array<{ az: string; points: SeriesPoint[] }>): Array<{ t: number; az: string; v: number }>`(시각은 밀리초), `DetailPanel({ type, onClose })`

- [ ] **Step 1: 차트 규칙 확인.** `dataviz` 스킬을 호출한다. `ztd-charts@0.14.0`의 `dist/index.d.ts`에서 `LineChartProps`, `BrushProps`, `ThemeProvider`의 속성을 읽고 문서에 없는 속성은 쓰지 않는다.
- [ ] **Step 2: 테스트 작성**

```ts
// toChartRows: two AZs with 2 and 3 points -> 5 rows, t = epochSec * 1000, ordered by az then t
// toChartRows: an AZ with no points contributes no rows
// DetailPanel: shows one AzTable row per AZ of the selected region with price, savings, score, price-change time and collection time
// DetailPanel: period buttons 7, 14, 30, 90 request /api/series with that days value; 14 is the default
// DetailPanel: every AZ empty -> the text of 'detail.noHistory' instead of a chart
// DetailPanel: a family-score type shows the basis sizes; a type whose config is absent or skipped shows the reason
// DetailPanel: Esc and the close button call onClose; focus moves into the panel on open and returns to the row on close
// DetailPanel: the series request failing shows 'detail.loadFailed' and keeps the AZ table visible
```

- [ ] **Step 3: 실행해 실패 확인.** `npx vitest run --project web`
- [ ] **Step 4: 구현.** 넓은 화면에서는 오른쪽 패널, 900px 미만에서는 전체 화면이다. 리전 탭으로 리전을 바꾼다. 가격 이력은 AZ별 선이고 `brush`로 구간을 끌어 변화를 확인한다. 점수 이력은 계단형 선(`curve="step"`이 없으면 직선)이다. 중단 빈도 구간은 `INTERRUPTION_LABELS`의 글자로 표시한다. 예측과 "챗봇에 묻기"는 계획 3과 4에서 추가한다.
- [ ] **Step 5: 통과 확인.** 테스트 통과, `npm run check`

### Task 15: 수집 상태 화면

**Files:**
- Create: `packages/web/src/views/collect/{CollectView.tsx,health.ts}`
- Test: `packages/web/src/views/collect/{health.test.ts,CollectView.test.tsx}`

**Interfaces:**
- Consumes: 작업 11의 `/api/status`, `JobStatus`
- Produces: `export function jobHealth(j: JobStatus, now: number): 'ok' | 'late' | 'failed' | 'never'`

- [ ] **Step 1: 테스트 작성**

```ts
// jobHealth: okAt null and errAt null -> 'never'; errAt > okAt -> 'failed'
// jobHealth: now - okAt > 3 * expectedIntervalSec -> 'late'; otherwise 'ok' (Review Focus 3)
// CollectView: a table row per job and region with last success time, count, health as text, and the error text when present
// CollectView: scores block shows active, pending, skipped, total, the current interval in minutes and, when set, the last limit-error time
// CollectView: a status request failing shows 'collect.loadFailed', never an empty table
```

- [ ] **Step 2: 실행해 실패 확인.** `npx vitest run --project web`
- [ ] **Step 3: 구현.** 30초마다 다시 받는다. Bedrock 호출 수와 한도는 계획 3에서 추가한다.
- [ ] **Step 4: 통과 확인.** 테스트 통과, `npm run check`

### Task 16: PWA

**Files:**
- Create: `packages/web/src/pwa/{swConfig.ts,OfflineBanner.tsx,UpdatePrompt.tsx,register.ts}`, `packages/web/public/icons/{icon-192.png,icon-512.png,icon-maskable-512.png}`, `scripts/build-icons.mjs`, `packages/web/src/assets/icon.svg`
- Modify: `packages/web/vite.config.ts`(`vite-plugin-pwa`), `packages/web/src/App.tsx`
- Test: `packages/web/src/pwa/{swConfig.test.ts,OfflineBanner.test.tsx}`

**Interfaces:**
- Produces: `export const runtimeCaching: RuntimeCaching[]`, `export const manifest: ManifestOptions`, `export const navigateFallbackDenylist: RegExp[]`

- [ ] **Step 1: 테스트 작성**

```ts
// swConfig.test.ts
// the rule matching '/api/snapshot/us-east-1' and '/api/catalog/instances' is StaleWhileRevalidate, cacheName 'sm-data', cacheableResponse statuses [200] (Review Focus 4)
// '/api/chat', '/api/forecast', '/api/me', '/api/status', '/api/series', '/auth/login' match a NetworkOnly rule or no rule
// navigateFallbackDenylist matches '/api/x', '/auth/login', '/healthz' and does not match '/collect'
// manifest: display 'standalone', icons of 192, 512 and a 512 with purpose 'maskable', a theme_color, name and short_name set
// OfflineBanner.test.tsx
// offline with loadedAt set -> renders translate(lang, 'offline.banner', { time }) with the snapshot's built-at time
// online -> renders nothing
// build output (run after `npm run build`): dist has manifest.webmanifest, sw.js and the three icons
```

- [ ] **Step 2: 실행해 실패 확인.** `npx vitest run --project web`
- [ ] **Step 3: 구현.** `vite-plugin-pwa`의 `generateSW`, `registerType: 'prompt'`를 쓴다. 앱 파일은 사전에 캐시한다. 새 버전이 있으면 새로 고침 안내를 한 번 표시한다. 설치 안내는 메뉴 안에만 둔다. 로그아웃할 때 `sm-data` 캐시를 지운다. 아이콘은 `scripts/build-icons.mjs`(`sharp`)가 `icon.svg`에서 만든다.
- [ ] **Step 4: 통과 확인.** 테스트 통과, `npm run build`, `npm run check`

### Task 17: 화면 테스트와 UI 슬롭 점검

**Files:**
- Create: `packages/web/playwright.config.ts`, `packages/web/e2e/{status,prefs,offline,a11y}.spec.ts`, `fixtures/dev-data/`(작업 5의 응답 예시로 만든 작은 스냅샷과 테이블)
- Create: `scripts/make-dev-data.mjs`

**Interfaces:**
- Consumes: 작업 10의 `DATA_DIR`, `DEV_AUTH`. 테스트 서버는 `DATA_DIR=fixtures/dev-data DEV_AUTH=1 node packages/api/dist/server.js`다.

- [ ] **Step 1: 브라우저 확인.** `ls ~/.cache/ms-playwright`로 Chromium이 있는지 확인하고 없을 때만 `npx playwright install chromium`을 실행한다. 설치 전후에 `df -h /`로 남은 공간을 확인한다.
- [ ] **Step 2: 테스트 작성**

```ts
// status.spec.ts: the table lists the fixture types; choosing GPU leaves only GPU types; the URL carries mode=gpu and reloading keeps it
// status.spec.ts: clicking the us-east-1 price header sorts ascending, again descending; back restores the previous order
// status.spec.ts: opening g6e.4xlarge shows the AZ table and a price chart; Esc closes it and focus returns to the row
// status.spec.ts: Ctrl+K, typing 'p5.48', Enter opens that type
// prefs.spec.ts: switching to English leaves no Hangul in document.body.innerText; reload keeps English
// prefs.spec.ts: switching to dark sets html[data-theme=dark]; reload keeps it; no console error and no CSP violation in either theme
// offline.spec.ts: after a first load, context.setOffline(true) and reload -> the table still renders and the offline banner shows the collection time
// offline.spec.ts: a 401 from /api/snapshot navigates to /auth/login once (Review Focus 4)
// a11y.spec.ts: axe finds no serious or critical violation on '/', '/?open=g6e.4xlarge', '/collect', in light and dark
// a11y.spec.ts: at 360px and at 1760px wide there is no horizontal scroll on the page body
```

- [ ] **Step 3: 실행과 수정.** `npx playwright test`, 실패한 항목을 수정해 모두 통과시킨다.
- [ ] **Step 4: UI 슬롭 점검.** `my-plugins:ui-deslop` 스킬을 호출해 화면을 점검하고 찾은 항목을 수정한다. 화면 문구는 `my-plugins:kor-deslop`의 패턴으로 한 번 점검한다. 수정 뒤 Step 3을 다시 실행한다.
- [ ] **Step 5: 확인.** `npm run check`

### Task 18: 이미지, CloudFormation 템플릿, 매니페스트

**Files:**
- Create: `Dockerfile`, `infra/core.yaml`, `infra/edge.yaml`, `infra/env.example.sh`
- Create: `infra/k8s/{namespace,api,ingress,cronjobs,backfill-job}.yaml`

**Interfaces:**
- Produces: 스택 이름 `spot-monitor-core`, `spot-monitor-edge`. 네임스페이스 `spot-monitor`, 서비스 계정 `spot-monitor-api`, `spot-monitor-collector`.

`core` 출력: `RepositoryUri`, `BucketName`, `TableName`, `UserPoolId`, `UserPoolClientId`, `CognitoDomain`, `OriginVerifySecretArn`, `CookieKeySecretArn`, `AlbSecurityGroupId`. `core` 파라미터: `PublicBaseUrl`(기본값 `https://pending.invalid`), `VpcId`, `VpcOriginSecurityGroupId`, `ClusterSecurityGroupId`, `ClusterName`. `edge` 파라미터와 출력은 `apps/cma/infra/edge.yaml`과 같다.

매니페스트의 치환 변수: `IMAGE`, `TABLE_NAME`, `BUCKET_NAME`, `COGNITO_DOMAIN`, `COGNITO_CLIENT_ID`, `COGNITO_USER_POOL_ID`, `COOKIE_KEY_SECRET_ID`, `PUBLIC_BASE_URL`, `ALB_SUBNET_IDS`, `ALB_SG_ID`, `ALB_BACKEND_SG_ID`, `ORIGIN_VERIFY_VALUES`, `PRICES_SUSPEND`.

- [ ] **Step 1: `Dockerfile`.** `apps/cma`의 Dockerfile과 같은 기준 이미지(`public.ecr.aws/docker/library/node:24-bookworm-slim`, 다이제스트 고정)를 쓰는 다단계 빌드다. 빌드 단계에서 `npm ci`와 `npm run build`를 실행하고 실행 단계에는 `dist`와 운영 의존성만 둔다. `USER 65532:65532`, 포트 8080, 기본 명령은 API 서버다. 실행 단계에 `scripts/bedrock-check.mjs`도 포함한다(작업 20의 확인에 쓴다). CronJob은 같은 이미지에 `command: ["node", "packages/collector/dist/cli.js", "<작업>"]`을 쓴다.
- [ ] **Step 2: `infra/core.yaml`.** `apps/cma/infra/core.yaml`에서 ECR 저장소, 데이터 버킷, 테이블, Cognito 사용자 풀과 도메인과 클라이언트, 시크릿 2개, ALB 보안 그룹, Pod Identity 연결을 옮긴다. 다른 점은 다음과 같다.

| 리소스 | 설정 |
|---|---|
| 테이블 | 키 `pk`, `sk`(문자열), 온디맨드 과금, TTL 속성 `ttl` |
| API 역할 | 테이블 `GetItem`, `PutItem`, `UpdateItem`, `DeleteItem`, `Query`. 버킷 `GetObject`. 쿠키 키 시크릿 `GetSecretValue`. Bedrock은 아래 표 |
| 수집 역할 | `ec2:DescribeSpotPriceHistory`, `ec2:GetSpotPlacementScores`, `ec2:DescribeInstanceTypes`, `ec2:DescribeInstanceTypeOfferings`, `ec2:DescribeAvailabilityZones`, `pricing:GetProducts`. 테이블 `GetItem`, `PutItem`, `UpdateItem`, `Query`, `BatchWriteItem`. 버킷 `GetObject`, `PutObject`. Bedrock은 Sonnet 5.5만 |
| Pod Identity | 두 서비스 계정에 역할 하나씩 |
| Cognito | 가입 비활성화(`AllowAdminCreateUserOnly: true`), 비밀번호 최소 8자, 인가 코드와 PKCE, 클라이언트 시크릿 없음 |

Bedrock 권한은 액션 `bedrock:InvokeModel`, `bedrock:InvokeModelWithResponseStream`이고 리소스는 모델마다 세 개다. 작업 2에서 다른 형식이 필요하다고 확인되면 그 결과를 따른다.

```
arn:${AWS::Partition}:bedrock:${AWS::Region}:${AWS::AccountId}:inference-profile/global.anthropic.claude-haiku-5-5
arn:${AWS::Partition}:bedrock:${AWS::Region}::foundation-model/anthropic.claude-haiku-5-5*
arn:${AWS::Partition}:bedrock:::foundation-model/anthropic.claude-haiku-5-5*
```

- [ ] **Step 3: `infra/edge.yaml`.** `apps/cma/infra/edge.yaml`을 옮긴다. 캐시 동작은 기본 경로가 캐시 없음, `/assets/*`와 `/icons/*`가 캐시이고 origin 응답 대기 시간은 60초다.
- [ ] **Step 4: 매니페스트.** `apps/cma/infra/k8s/web.yaml`의 구성을 따른다.

| 파일 | 내용 |
|---|---|
| `namespace.yaml` | Namespace, ServiceAccount 2개 |
| `api.yaml` | Deployment(복제본 2, AZ 분산 `DoNotSchedule`, 요청 100m과 256Mi, 한도 500m과 512Mi, `/healthz` 프로브), Service, PodDisruptionBudget `minAvailable: 1` |
| `ingress.yaml` | 내부 ALB, 대상 유형 `ip`, HTTP 80, `X-Origin-Verify` 조건, 기본 동작 403, 유휴 제한 시간 120초 |
| `cronjobs.yaml` | prices `*/10 * * * *`, scores `5,35 * * * *`, advisor `15 */6 * * *`, catalog `40 3 * * *`. `concurrencyPolicy: Forbid`, `backoffLimit: 0`, 성공 기록 1개와 실패 기록 3개, `activeDeadlineSeconds` 540(prices), 1500(scores), 300(advisor), 900(catalog) |
| `backfill-job.yaml` | `backfill` Job. `activeDeadlineSeconds: 7200`, `backoffLimit: 3`, 요청 250m과 512Mi, 한도 1Gi, Node.js 힙 768MB |

모든 Pod 템플릿에 Global Constraints의 노드 선택, 계측 주입 방지 주석, 보안 설정과 `sidecar.istio.io/inject: "false"`를 설정한다. 읽기 전용 파일 시스템이므로 `/tmp`에 `emptyDir`을 연결한다.

- [ ] **Step 5: 검사.** 아래가 모두 통과해야 한다.

```bash
cfn-lint infra/core.yaml infra/edge.yaml                                   # no findings
for f in infra/k8s/*.yaml; do IMAGE=x TABLE_NAME=x BUCKET_NAME=x ... envsubst < "$f" | kubectl --context icn-eks-01 apply --dry-run=client -f - ; done
docker buildx build --platform linux/arm64 -t spot-monitor:local --load .
docker run --rm -d -p 18080:8080 -e DEV_AUTH=1 -e DATA_DIR=/data -v "$PWD/fixtures/dev-data:/data:ro" --read-only --tmpfs /tmp spot-monitor:local
curl -s localhost:18080/healthz                                            # {"ok":true}
npm run check                                                              # identifiers check passes on infra/
```

확인 뒤 로컬 컨테이너를 이 단계에서 만든 컨테이너 ID로 중지한다.

### Task 19: 배포 스크립트와 배포 후 검증

**Files:**
- Create: `scripts/{preflight,deploy,create-user,pause,cleanup}.sh`, `scripts/verify-live.mjs`
- Test: `scripts/deploy.test.sh`

**Interfaces:**
- Produces:

```
scripts/preflight.sh [--emit-env]            # checks tools, cluster, subnets, SGs; writes infra/env.local.sh (git-ignored)
scripts/deploy.sh <core|image|manifests|edge|callback|backfill|status> [--dry-run]
scripts/create-user.sh <username>            # reads the password from standard input, never from an argument
scripts/pause.sh <on|off>                    # suspends or resumes every CronJob in the namespace
scripts/cleanup.sh <all> --yes               # deletes manifests, then edge, then core; run only on the user's word
node scripts/verify-live.mjs                 # exits 0 when every check passes
```

- [ ] **Step 1: 테스트 작성** (`scripts/deploy.test.sh`, `aws`, `kubectl`, `docker`를 기록만 하는 가짜 명령으로 바꿔 실행)

```bash
# deploy.sh core --dry-run     -> creates a change set and never calls execute-change-set
# deploy.sh image              -> the tag is the first 12 hex of a SHA-256 over Dockerfile, package-lock.json and packages/ (same inputs, same tag)
# deploy.sh manifests          -> every kubectl call has --context icn-eks-01; fails with a message when core outputs are missing
# deploy.sh manifests          -> PRICES_SUSPEND is true while state/prices/<home region>.json.gz is missing in the bucket, false after
# deploy.sh backfill           -> suspends the prices CronJob, creates the Job, waits, resumes prices even when the Job fails
# deploy.sh callback           -> updates core with PublicBaseUrl=https://<distribution domain> and re-applies manifests
# create-user.sh name pw       -> exits 2 with usage (a password argument is refused)
# cleanup.sh all               -> exits 2 without --yes
# pause.sh on                  -> patches every CronJob with suspend true
```

- [ ] **Step 2: 실행해 실패 확인.** `bash scripts/deploy.test.sh`
- [ ] **Step 3: 구현.** `apps/cma/scripts`의 `preflight.sh`, `deploy.sh`(`deploy_stack`, `origin_verify_*`, `web_manifest`, `cmd_edge`, `cmd_callback`), `create-user.sh`, `cleanup.sh`를 옮긴다. 다른 점은 단계 이름, 이미지 태그 계산(git 대신 내용 해시), `backfill` 단계다. 스택은 변경 세트와 `--disable-rollback`으로 배포한다. `preflight`는 ALB 서브넷과 `general` NodePool 노드의 서브넷이 프라이빗인지(라우팅 테이블에 인터넷 게이트웨이 경로가 없는지) 확인한다.
- [ ] **Step 4: `verify-live.mjs`.** `apps/cma/scripts/verify-live.mjs`의 로그인 방식(임시 사용자를 만들고 임의 비밀번호를 표준 입력으로 전달, 끝나면 삭제, Playwright로 호스팅 UI 로그인)을 옮긴다. 확인 항목은 다음과 같다.

| 항목 | 기대 결과 |
|---|---|
| 로그인 없이 `/api/snapshot/ap-northeast-2` | 401 |
| `/healthz` | 200 |
| 로그인 후 리전 4개의 스냅샷 | `pricesAt`이 30분 이내, 타입 수 500개 이상, `content-encoding: gzip` |
| 응답 헤더 | 작업 10의 CSP 값 |
| `/manifest.webmanifest`, `/sw.js` | 200과 올바른 콘텐츠 유형 |
| `/assets/*` 두 번째 요청 | `x-cache`가 `Hit from cloudfront` |
| ALB | `internal`이고 보안 그룹의 인바운드 규칙이 VPC origin 보안 그룹의 80 포트 하나뿐 |
| Pod와 노드 | 모든 Pod가 `general` NodePool의 프라이빗 서브넷 노드에 있고 API Pod 2개의 AZ가 다르다 |
| 계측 주입 | Pod에 OpenTelemetry init 컨테이너가 없다 |

SSE 시간과 예측 호출의 확인은 계획 3과 4에서 추가한다.

- [ ] **Step 5: 통과 확인.** `bash scripts/deploy.test.sh`, `bash -n scripts/*.sh`, `npm run check`

### Task 20: 첫 배포

이 작업만 AWS 리소스를 만든다. Step 1의 승인 없이는 Step 2 이후를 실행하지 않는다.

- [ ] **Step 1: 승인 요청.** 아래 내용을 한 번에 보여 주고 승인을 받는다.

| 항목 | 내용 |
|---|---|
| 스택 `spot-monitor-core`(서울) | ECR 저장소 1, S3 버킷 1, DynamoDB 테이블 1, IAM 역할 2와 Pod Identity 연결 2, Cognito 사용자 풀 1, 시크릿 2, 보안 그룹 1 |
| 스택 `spot-monitor-edge` | CloudFront VPC origin 1, 배포 1 |
| `icn-eks-01` | 네임스페이스 `spot-monitor`, Deployment 1(Pod 2), CronJob 4, Job 1, Ingress 1(내부 ALB 1) |
| 비용 상한(Bedrock 제외) | 월 100 USD. ALB 약 17~22, 노드 추가 시 28~56, DynamoDB 약 4, NAT 데이터 처리 약 2, 그 밖에 3 미만(모두 추정) |
| 첫 적재 | DynamoDB 쓰기 한 번에 10 USD 미만, 약 1시간 |
| 정리 | `scripts/cleanup.sh all --yes`, 사용자가 요청할 때만 |

- [ ] **Step 2: 배포 전 확인.** `scripts/preflight.sh --emit-env`. `kubectl --context icn-eks-01 get nodes -l karpenter.sh/nodepool=general -o wide`로 노드 수를 기록한다.
- [ ] **Step 3: core와 이미지.** `scripts/deploy.sh core --dry-run`으로 변경 세트를 확인하고 `scripts/deploy.sh core`, `scripts/deploy.sh image`를 실행한다. 기대 결과: 스택 `CREATE_COMPLETE`, ECR에 태그 1개
- [ ] **Step 4: 매니페스트.** `kubectl diff`로 계측 주입이 없는지 확인한 뒤 `scripts/deploy.sh manifests`. 기대 결과: API Pod 2개 `Ready`, Ingress에 ALB 주소. 첫 적재 전이므로 prices CronJob은 멈춘 상태로 만들어진다.
- [ ] **Step 5: edge와 콜백.** `scripts/deploy.sh edge`, `scripts/deploy.sh callback`. 기대 결과: 배포 상태 `Deployed`. CloudFront 주소는 화면에 출력만 하고 파일에 쓰지 않는다.
- [ ] **Step 6: 첫 수집과 첫 적재.** catalog와 advisor CronJob에서 Job을 한 번씩 만들어 실행하고 `scripts/deploy.sh backfill`을 실행한다. 기대 결과: backfill Job 완료, prices CronJob 재개, 10분 안에 스냅샷 4개 생성. 진행 중에는 경과 시간과 남은 시간을 알린다.
- [ ] **Step 7: 사용자 생성.** 사용자가 채팅으로 아이디와 비밀번호를 주면 `scripts/create-user.sh <username>`에 비밀번호를 표준 입력으로 전달해 만든다. 비밀번호는 어디에도 기록하지 않는다.
- [ ] **Step 8: 검증.** `node scripts/verify-live.mjs`, 기대 결과: 모든 항목 통과. 노드 수와 Pod가 배치된 노드를 Step 2의 기록과 함께 보고한다.
- [ ] **Step 9: Pod 역할의 Bedrock 권한 확인.** API Pod에서 `kubectl exec`로 `node scripts/bedrock-check.mjs`를 실행한다(이미지에 스크립트를 포함한다). 기대 결과: 두 모델 호출 성공
- [ ] **Step 10: 하루 뒤 확인.** 수집 상태 화면에서 scores의 `active` 수와 한도 오류 여부를 확인하고 "이후 계획" 장의 표에 쓴다.

---

## 이후 계획

계획 1의 확인 결과를 아래 표에 쓴다. 계획 2~4는 이 값을 전제로 작성한다.

| 확인 | 결과 |
|---|---|
| Bedrock SDK 클라이언트와 Haiku `effort`(작업 2) | 2026-12-19 측정. 클라이언트는 `@anthropic-ai/bedrock-sdk` 1.4.0의 `AnthropicBedrock`(`bedrock-runtime`)이고 모델 ID는 `global.anthropic.claude-haiku-5-5`, `global.anthropic.claude-sonnet-5-5`다. `AnthropicBedrockMantle`은 이 계정의 서울 리전에서 두 모델 모두 404(`The model 'anthropic.claude-haiku-5-5' does not exist`)를 반환해 쓰지 않는다. Haiku의 `effort`는 `medium`이다. 도구 호출 1회를 포함한 첫 답변 텍스트의 중앙값이 `low` 1.02~1.15초, `medium` 1.11~1.13초(각 3회, 두 번 실행)여서 둘 다 목표 2.5초 안이다. 모델의 첫 스트림 이벤트는 약 0.57~0.59초에 도착하므로 0.3초 목표의 첫 SSE 이벤트는 모델 호출 전에 서버가 보내는 `status`여야 한다. Sonnet 구조화된 출력(`messages.parse`, `zodOutputFormat`, thinking 기본값, `tool_choice` 없음)은 3회 모두 스키마에 맞았고 중앙값 0.82~0.86초, 입력 312토큰, 출력 25토큰이었다. |
| Bedrock 호출에 필요한 IAM 형식(작업 2, 작업 20) | 작업 2는 개발 서버의 권한으로 호출해 최소 권한을 확인하지 못했다. 작업 18의 정책은 `bedrock:InvokeModel`, `bedrock:InvokeModelWithResponseStream`을 추론 프로파일 ARN과 두 형식의 foundation-model ARN에 허용하는 형태로 쓰고, 작업 20에서 Pod의 역할로 `bedrock-check.mjs`를 실행해 확인한다. |
| placement score 한도 오류의 이름, 새 구성 한도, 반복 요청 가능 여부(작업 8, 작업 20) | 2026-12-19 측정(로컬 실행 두 번, 10:27Z와 11:09Z). 한도 오류의 이름은 `MaxConfigLimitExceeded`이고 메시지는 `You’ve exceeded your maximum allowed Spot placement configurations. You can retry configurations that you used within the last 24 hours, or wait for 24 hours before specifying a new configuration.`다. 첫 실행에서 리전마다 GPU 구성 10개(합계 40개)가 성공했다. 42분 뒤 실행에서 같은 40개는 다시 성공했고 새 구성은 네 리전 모두 첫 요청에서 거절됐다. 이 계정에서 새 구성은 24시간에 리전당 10개까지로 보인다. 계정 전체 40개 한도일 가능성은 구분하지 못했다. 이미 요청한 구성은 30분 주기로 반복 요청할 수 있다. 24시간 뒤에 새 구성을 더 받는지는 작업 20의 다음 날 확인에서 본다. 더 받지 않으면 점수는 리전당 구성 10개로 고정되므로, 어떤 GPU 타입 10개를 수집할지는 계획 2의 `servable` 우선순위가 정한다. |
| placement score 하루 뒤 확인(작업 20 Step 10) | 2026-12-21 확인. 처음 방식(리전마다 그 리전의 엔드포인트에 요청, AZ 점수)은 2026-12-20T12:06Z에 구성 751개 중 40개만 활성이었고 새 구성은 계속 `MaxConfigLimitExceeded`로 거절됐다. 계획 1d에서 요청 하나가 네 리전을 지정해 리전 점수를 받는 방식으로 바꿨고 구성은 148개(GPU 타입 55개, 일반 계열 93개)가 됐다. 새 구성 한도에는 정해진 숫자가 없다. EC2 User Guide는 의도한 용도와 다른 패턴을 감지하면 24시간 동안 새 구성을 제한할 수 있다고만 쓴다. 서울 엔드포인트는 2026-12-20T16:05Z에 11번째 새 구성을 거절했고, 같은 구성을 us-east-1 엔드포인트는 16:10Z에 받았다. 새 구성을 리전 엔드포인트 네 곳에 나눠 보내는 변경(계획 1d 작업 5)을 2026-12-20T22:49Z에 배포한 뒤 네 번의 실행(23:05Z, 23:35Z, 2026-12-21T00:05Z, 00:35Z)에서 새 구성 138개가 거절 없이 활성화됐다. 2026-12-21T00:35:03Z부터 148개가 모두 활성이다(us-east-1 48개, us-west-2 45개, ap-northeast-1 45개, 서울 10개). 한도 오류는 2026-12-20T16:05Z의 한 번뿐이고, 이미 사용한 구성의 반복 요청이 거절된 적은 없다. 24시간 넘게 수집을 멈춘 뒤 사용한 구성이 다시 새 구성으로 계산될 때의 동작은 측정하지 못했다. 그래서 검토의 Important 3(긴 중지 뒤 복구 규칙 없음)은 그대로 두고, `pause.sh on`을 24시간 넘게 쓰지 않는 규칙을 유지한다. |

| 계획 | 추가할 것 |
|---|---|
| 2. GPU와 모델 | 계산식을 보여 주는 터미널 창 모양의 상자(복사 버튼), `config/models.yaml`, `models` 작업(Hugging Face API), `shared`의 적합성 계산, `/api/catalog/models`, 화면(표 보기, 조합 보기, 직접 입력), scores 우선순위의 `servable` 집합 |
| 3. 예측 | Sonnet 5.5 호출과 구조화된 출력, `forecast` 작업(관심 목록 실행, 오차 계산), `/api/forecast`(SSE), `/api/watchlist`, 호출 한도, 예측 화면, 수집 상태의 Bedrock 호출 수 |
| 4. 챗봇 | 도구 7개, Haiku 5.5 스트리밍과 도구 실행, `/api/chat`(SSE), 챗봇 패널, 호출 한도, `verify-live`의 SSE 시간 확인 |
