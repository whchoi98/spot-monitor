# Spot Monitor 계획 1d: 리전 묶음 점수 수집 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** placement score 요청을 타입 묶음 하나당 네 리전 한 번으로 바꾸고 이전 세대 계열을 수집 대상에서 제외해, 계정의 요청 구성 한도 안에서 모든 대상의 점수를 며칠 안에 수집한다.

**Architecture:** 리전별 구성(`ScoreConfig`)과 리전별 상태 항목은 그대로 둔다. scores 작업이 같은 `id`와 같은 타입 목록을 가진 구성을 한 묶음으로 요청하고(`SingleAvailabilityZone: false`, `RegionNames`에 묶음의 모든 리전) 응답의 리전 점수를 리전별 레이어와 시계열에 쓴다. 스냅샷은 타입마다 리전 점수 하나를 갖는다. 스택 변경은 없다.

**Tech Stack:** 기존과 같다. 새 의존성 없음.

**Spec:** `docs/superpowers/specs/2026-12-19-spot-monitor-design.md` 5.1. 이 계획은 사용자의 2026-12-20 지시 세 가지를 반영한다: "해결방법 1로"(리전 묶음 요청), "일반 CPU 5세 포함 이하 제외", "GPU G4 포함 이하 세대 제외".

## 확인한 사실 (2026-12-20)

- 개발 서버에서 `g5g.xlarge`와 네 리전으로 `SingleAvailabilityZone` 없이 한 번 요청했고 12:33Z에 성공했다. 응답은 `{ Region, Score }` 4개다(서울 9, 도쿄 2, 버지니아 북부 9, 오레곤 9). 이전 한도 오류(2026-12-19T15:35Z)에서 24시간이 지나기 전이다.
- 운영 카탈로그 기준 리전별 구성은 GPU 235개, 일반 계열 498개, 크기 3개 미만 18개다. 세대 제외 후 GPU 197개, 일반 314개이고 묶음으로는 GPU 52개, 일반 93개, 합계 145개다. 제외 후 리전마다 타입 목록이 다른 계열은 없다. 리뷰 후 GPU 규칙을 G 계열로 좁힌 뒤에는 2026-12-19 카탈로그 사본 기준 GPU 207개, 묶음 GPU 55개, 일반 93개, 합계 148개다.
- 첫 수집(2026-12-20T16:05Z)에서 새 요청은 10개만 수락됐고 11번째(`g6.2xlarge`, 네 리전)는 `MaxConfigLimitExceeded`로 거절됐다. 거절된 요청을 16:10Z에 us-east-1 엔드포인트로 한 번 보냈더니 수락됐다. 한도는 요청을 받는 리전 엔드포인트마다 24시간에 새 구성 10개다. 이전 방식이 40개를 수락받은 것은 리전마다 자기 엔드포인트에 요청했기 때문이다. 12:33Z의 `g5g.xlarge` 요청도 서울 엔드포인트의 10개에 들어갔다.
- 제외되는 GPU 계열은 g4dn이다(리뷰 전에는 p3dn, p4d, p4de도 제외했다). 제외되는 일반 계열 51개에는 t3, t3a, t4g, i4i, x2 계열, inf1, inf2가 들어 있다.

## 정한 것

- 세대는 계열 이름의 첫 숫자다(`/^[a-z]+(\d+)/`). GPU 타입(`isGpuType`)은 G 계열(`/^gr?\d/`)의 4 이하, 그 밖의 계열은 5 이하를 제외한다. P 계열과 다른 GPU 계열은 세대와 무관하게 수집한다(리뷰 후 변경: 사용자 지시는 "G4"이고, p4d와 p4de는 A100 점수의 유일한 출처다). 숫자를 읽지 못하면 제외하지 않는다. 제외는 점수 수집에만 적용하고 현황 표와 가격 수집은 그대로다(사용자 확인 대기, 답이 오면 그에 따른다).
- 제외한 구성의 상태는 `skipped`, 사유는 `old-generation`이다.
- 요청의 정체는 `<타입 목록>@<정렬한 리전 목록>`이다. 상태 항목의 `req`가 지금 묶음의 값과 같을 때만 "이미 쓴 구성"이다. 묶음의 리전이 바뀌면 모든 구성원이 새 구성이 된다.
- 예산(`newPerRun`, `newPerDay`), `maxActive`, `okCount`, `newCount`는 묶음 수로 센다.
- 일반 계열의 24시간 대기 조건을 없앤다. GPU 구성이 우선순위에서 앞서고 남은 예산이 일반 계열에 간다. `gpuAllActiveAt`은 기록만 한다.
- 이전 방식의 상태와 진행 항목은 읽지 않는다: `PK_SCORE_CONFIG = 'C#score2'`, `SK_ROLLOUT = 'scores#rollout2'`. 이전 항목은 그대로 두므로 이전 이미지로 되돌리면 이전 방식이 멈춘 자리에서 이어진다.
- 리전 점수는 레이어의 `latest[configId][REGION_SCORE_KEY]`와 시계열 `scoreSeriesPk(region, configId, REGION_SCORE_KEY)`에 쓴다(`REGION_SCORE_KEY = 'region'`). 레이어의 그 밖의 항목은 실행마다 지운다.
- 스냅샷의 `TypeStatus`에 `score`, `scoreAt`을 추가한다. `AzStatus.score`, `scoreAt`은 타입에 남기고 항상 null이다. `summarize`는 `TypeStatus.score`가 있으면 그 값을 쓰고 없으면(이전 스냅샷) AZ 최댓값을 쓴다.
- 요청을 보낼 엔드포인트(Task 5): 새 요청은 열려 있는 엔드포인트에 차례로 보낸다. 목록은 `ScoreOpts.endpoints`이고 기본값은 대시보드의 네 리전이다(`SCORE_ENDPOINTS`로 바꾼다). 응답한 엔드포인트를 상태 항목의 `via`에 기록하고, 이미 쓴 요청은 그 엔드포인트로 다시 보낸다. `via`가 없는 항목은 서울(`HOME_REGION`)이다.
- 엔드포인트가 한도로 거절하면 진행 항목의 `limitAt[엔드포인트]`에 그 실행 시각을 기록하고, 거절된 새 요청은 같은 실행에서 다음 엔드포인트로 보낸다. 엔드포인트는 24시간에 한 간격(30분)을 더한 뒤의 실행부터 다시 열린다. `limitAt`이 없는 진행 항목은 `lastLimitErrAt`을 서울 엔드포인트의 시각으로 읽는다.
- 화면: AZ 표의 점수 컬럼 삭제, 점수 이력은 리전 한 줄, 문구 "AZ 점수 가운데 가장 높은 값"을 "리전 점수"로 고친다.

## Global Constraints

- 계획 1, 1b, 1c의 Global Constraints가 그대로 적용된다.
- 커밋하지 않는다. 브랜치는 `feat/gpu-models`(계획 2와 같은 작업 트리)다.
- 배포(`scripts/deploy.sh image`, `manifests`)와 scores CronJob의 `SCORE_NEW_PER_RUN=0` 설정은 사용자 승인 뒤에만 한다. 2026-12-20 12:40Z에 질문했다.
- 모든 변경은 실패하는 테스트를 먼저 쓴다. 각 Task는 `npm run check` 종료 코드 0으로 끝낸다. Task 3 뒤에 `npm run e2e`도 통과해야 한다.

## Review Focus

1. 응답에 묶음의 리전 일부가 없을 때: 그 리전의 값만 비고 다른 리전은 기록한다. 묶음에 없는 리전이 응답에 있으면 버린다.
2. 묶음의 리전 목록이 바뀔 때(카탈로그 변경): 모든 구성원이 대기로 돌아가고 새 구성 예산을 쓴다. 이전 점수는 표시하지 않는다.
3. 새 구성에서 한도 오류가 나면 그 실행에서 새 묶음 요청을 멈추고 이미 쓴 묶음은 계속 요청한다.
4. 이전 스냅샷(리전 점수 필드 없음)과 새 스냅샷을 화면이 모두 읽는다.
5. 세대를 읽지 못하는 계열 이름(`u-6tb1`)과 `p6-b200`, `c7i-flex` 같은 이름.

---

### Task 1: 세대 판정과 리전 묶음 계획 (shared, collector)

**Files:** Modify `packages/shared/src/instance.ts`, `instance.test.ts`, `types.ts`, `records.ts`, `packages/collector/src/scoreConfigs.ts`, `scoreConfigs.test.ts`, `packages/store/src/keys.ts`, `keys.test.ts`.

**Interfaces (Produces):**
- `generationOf(family: string): number | null`, `isOldGeneration(spec: Pick<InstanceSpec, 'family' | 'gpu'>): boolean` (shared)
- `ScoreSkipReason`에 `'old-generation'`, `ScoreConfigState.req?: string | null`, `REGION_SCORE_KEY = 'region'` (shared)
- `requestId(types: string[], regions: string[]): string`, `ScoreBundle { id: string; kind; types: string[]; regions: string[]; req: string; keys: string[]; fresh: boolean }`
- `planScoreRun(...)`의 결과에 `bundles: ScoreBundle[]` 추가. `request`, `activate`, `skip`은 구성 단위 그대로다.

- [ ] 테스트: `generationOf`('m7g' 7, 'p6-b200' 6, 'c7i-flex' 7, 'x2iedn' 2, 'u-6tb1' null), `isOldGeneration`(g4dn true, g5 false, p4d false(리뷰 후 변경), m5 true, m6i false, t4g true, `u-6tb1` false).
- [ ] 테스트(`planScoreRun`): 이전 세대 구성은 `old-generation`으로 skip하고 요청하지 않는다. 두 리전에 같은 타입이 있으면 묶음 하나이고 예산 1을 쓴다(`newPerRun: 1`에서 두 구성이 함께 `activate`). `req`가 다른 `active` 상태는 대기로 본다. `maxActive`는 묶음 단위다. GPU가 모두 요청되면 같은 실행에서 남은 예산이 일반 계열에 간다.
- [ ] RED 확인 후 구현, `npx vitest run packages/shared packages/collector/src/scoreConfigs.test.ts packages/store` 통과.

### Task 2: scores 작업, EC2 요청, 스냅샷, API

**Files:** Modify `packages/collector/src/aws/ec2.ts`, `deps.ts`, `testing/fakes.ts`, `jobs/scores.ts`, `scores.test.ts`, `snapshot.ts`, `snapshot.test.ts`, `packages/shared/src/status.ts`, `status.test.ts`, `packages/api/src/data/series.ts`, 관련 테스트.

**Interfaces (Produces):**
- `Ec2Api.regionScores(regions: string[], instanceTypes: string[]): Promise<Array<{ region: string; score: number }>>` (`placementScores`를 대체한다)
- `TypeStatus.score?: number | null`, `TypeStatus.scoreAt?: number | null`
- score 시계열 응답의 `series`는 `{ az: <리전 코드>, azId: 'region', points }` 하나다.

- [ ] 테스트(`runScores`): 묶음 하나에 요청 하나(리전 목록은 정렬). 두 리전의 레이어와 시계열에 리전 점수가 기록된다. 응답에 없는 리전은 값이 없고 실행은 성공한다. 새 묶음의 한도 오류 뒤에는 새 묶음을 요청하지 않고 이미 쓴 묶음은 요청한다. `newCount`는 묶음 수다. 모든 요청이 실패하면 기록 뒤에 실패한다. 레이어에 남아 있던 AZ 항목은 지워진다.
- [ ] 테스트: 스냅샷의 `TypeStatus.score`, `summarize`의 두 경로, 시계열 응답.
- [ ] RED 확인 후 구현, `npm run check` 통과.

### Task 3: 화면과 문구

**Files:** Modify `packages/web/src/views/status/detail/AzTable.tsx`, `score.ts`, `StatusTable.tsx`, `packages/shared/src/i18n/{ko,en}.ts`, `scripts/make-dev-data.mjs`, 관련 테스트와 e2e.

- [ ] AZ 표에서 점수 컬럼을 삭제한다. `old-generation` 사유 문구를 추가한다. `note.score`, `find.note.score`를 리전 점수로 고친다. 점수 조회 복사 명령이 리전 점수 요청과 같은 형태인지 확인한다.
- [ ] `npm run check`, `npm run build`, `npm run e2e` 통과.

### Task 4: 리뷰, 배포, 확인

- [ ] 새 리뷰어 한 명의 리뷰와 수정 한 번(계획 2와 묶지 않고 이 변경만).
- [ ] 승인 후: 노드 배치 확인, 백필 Job 없음 확인, `scripts/deploy.sh image`, `manifests --dry-run`, `manifests`, 노드 배치 확인. `SCORE_NEW_PER_RUN`을 설정했다면 2026-12-20T15:35Z 이후에 제거한다(새 진행 항목에는 이전 한도 오류 시각이 없어서, 이전 방식의 새 구성이 아직 한도에 잡혀 있을 때 새 요청을 보내면 24시간 동안 새 요청이 멈춘다).
- [ ] 다음 scores 실행의 로그(`okCount`, `activated`, `limitOnNew`)와 `/api/status`의 구성 수를 읽고 화면의 점수를 확인한다. 실패하면 이미지 `2235e7e7778f`로 되돌린다.

### Task 5: 엔드포인트 분산과 수집 상태 화면의 행 (첫 실행 뒤 추가)

첫 실행에서 계획의 가정(하루 약 40개)이 틀린 것을 확인해 추가한 작업이다. 요청 하나가 네 리전을 묻는 방식은 그대로이고 요청을 받는 엔드포인트만 나눈다.

- [x] 테스트(`planScoreRun`): 한 엔드포인트가 한도 오류 뒤 대기 중이어도 다른 엔드포인트가 열려 있으면 새 요청을 계획한다. `limitAt`이 없는 진행 항목은 서울 엔드포인트의 오류로 읽는다. 모든 엔드포인트가 대기 중이면 새 요청이 없다. 엔드포인트는 오류가 난 30분 구간에서 24시간과 한 간격이 지난 구간부터 열린다. 이미 쓴 요청은 `via`의 엔드포인트, 없으면 서울이다.
- [x] 테스트(`runScores`): 새 요청을 엔드포인트에 차례로 보내고 `via`를 기록한다. 한도로 거절되면 다음 엔드포인트로 보내고 거절한 엔드포인트를 `limitAt`에 기록한다. 모든 엔드포인트가 거절하면 새 요청을 멈추고 거절된 요청의 상태에 한도 오류를 기록한다. 이미 쓴 요청이 한도로 거절되면 그 엔드포인트도 닫는다.
- [x] 테스트(`nextRollout`, `scoreOptsFromEnv`): `limitAt` 병합과 이전 항목 변환, `SCORE_ENDPOINTS` 읽기.
- [x] 테스트(`GET /api/status`): 이전 방식의 진행 항목 `scores#rollout`을 작업 상태로 나열하지 않는다(수집 상태 화면에 `rollout` 행이 "실행 전"으로 표시되던 결함).
- [x] 구현: `ScoreConfigState.via`, `Rollout.limitAt`, `Ec2Api.regionScores(regions, types, via)`, `planScoreRun`의 `open`, `runScores`의 엔드포인트 선택, `SK_ROLLOUT_FIRST_SCHEME`.
- [x] 배포는 사용자 승인 후: `scripts/deploy.sh image`, `manifests --dry-run`, `manifests`. (2026-12-20T22:49Z 적용, 이미지 `d1d8943f07be`, 되돌릴 때는 `SCORE_ENDPOINTS=ap-northeast-2`를 설정하고 이미지는 유지한다.) 스택 변경은 없다(수집기 역할의 `ec2:GetSpotPlacementScores`에 리전 조건이 없다).
