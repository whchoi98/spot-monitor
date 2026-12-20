# Spot Monitor 계획 1c: 조건 검색, 공개 전환, 방문자 수 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Spot 용량이 필요한 사람이 요구 사양에서 출발해 타입과 리전을 정하고 선택한 묶음을 복사해 가는 "조건 검색" 화면을 추가하고, 사이트를 로그인 없이 공개하고, 방문자 수를 표시한다.

**Architecture:** 조건 검색은 웹이 이미 받는 스냅샷과 카탈로그만으로 계산한다(API 요청 추가 없음). 공개 전환은 API 설정 `ACCESS=public` 하나로 켜고, 보호 장치(주소별 요청 한도, 상태와 시계열 응답 재사용, 읽기 예산)는 API Pod 안에서 동작한다. 방문자 수는 기존 DynamoDB 테이블에 조건부 쓰기와 카운터 증가로 저장한다(스택 변경 없음).

**Tech Stack:** 기존과 같다(TypeScript 7, Vitest 5, fastify 5, React 19, ztd-charts 0.14.0, CSS Modules, Playwright, axe). 새 의존성 없음.

**Spec:** `docs/superpowers/specs/2026-12-20-spot-monitor-finder-public-design.md`

## Global Constraints

- 계획 1과 1b의 Global Constraints가 그대로 적용된다(리전 코드는 `regions.json`에서만, 클러스터는 네임스페이스 `spot-monitor` 안에서 추가만, 모든 kubectl 명령에 `--context icn-eks-01`, 식별자는 저장소에 넣지 않는다, 차트는 ztd-charts만, 알약 배지와 측면 강조 막대와 그라데이션과 이모지 없음, 상승 빨강과 하락 파랑, 값 없음은 `-`와 사유).
- 승인 범위는 `scripts/deploy.sh image`와 `scripts/deploy.sh manifests`다. `deploy.sh core|edge`, 새 AWS 리소스, 비용 상한 변경은 하지 않는다.
- 커밋하지 않는다(사용자가 요청할 때만). ledger는 `.superpowers/sdd/2026-12-20-spot-monitor-plan-1c-finder-public/progress.md`에 직접 쓰고 리뷰 범위는 `git diff HEAD`와 새 파일이다.
- 모든 변경은 실패하는 테스트를 먼저 쓰고 실패를 확인한 뒤 구현한다. 각 Task는 `npm run check` 종료 코드 0으로 끝낸다. Task 7부터는 `npm run e2e`도 통과해야 한다.
- 문구는 `packages/shared/src/i18n/{ko,en}.ts`에 같은 키로 넣는다. 추정값에는 항상 "추정"을 붙인다.
- 숫자: 표시 200행, 선택 20개, 추이 시리즈 8개(선택 없으면 5개), 사용 시간 1, 6, 24, 72, 168, 720(기본 24), 필요 대수 1~10000(기본 1), 요청 한도 주소당 1분 240건, 상태 재사용 30초, 시계열 재사용 5분과 300건, 시계열 읽기 Pod당 1분 30건(주소당 15건, 원본 재사용 20초와 8건), 접속 창 90초, 신호 30초, 같은 방문자 기록 20초, 새 방문자 주소당 1시간 30명과 Pod당 1분 120명, 집계 재사용 10초. 한도는 모두 Pod마다 따로 세므로 Pod 두 개인 사이트 전체로는 두 배다(주소당 1분 480건, 시계열 읽기 1분 60건, 새 방문자 주소당 1시간 60명과 1분 240명).

## Review Focus

1. 후보에 확보 점수가 하나도 없는 경우(일반 타입의 현재 상태): 최소 점수 조건과 점수순 정렬이 비활성화되고 사유를 표시한다. 주소에 `score`가 이미 있으면 조건을 풀 수 있어야 한다. (Task 6, 7, 8)
2. 중단 빈도가 없는 타입(12~19%): 유지 추정은 `-`와 사유이고 중단 빈도 조건을 걸면 후보에서 빠진다. 0%로 계산하지 않는다. (Task 1, 6)
3. `X-Forwarded-For`가 없거나 값이 하나이거나 위조된 값이 앞에 붙은 요청: 주소는 오른쪽에서 두 번째 값이고 없으면 연결 주소다. 위조한 앞쪽 값으로 한도를 피하지 못한다. (Task 3)
4. 쿠키를 저장하지 않는 클라이언트, 위조하거나 잘린 방문자 쿠키, 다른 출처의 `POST`: 누적 방문이 늘지 않고 500이 아닌 4xx로 답한다. DynamoDB 오류에는 503을 반환하고 숫자를 지어내지 않는다. (Task 5, 9)
5. 주소에 들어온 잘못된 값(`sel`의 없는 타입이나 리전, 21개 이상, `cap=0`, `hours=5`, `regions=zz`): 기본값으로 읽고 화면이 멈추지 않는다. 복사 형식에는 카탈로그에 있는 타입만 들어간다. (Task 6, 7)

---

### Task 1: 유지 추정 계산과 문구 키

**Files:** Create `packages/shared/src/survival.ts`, `packages/shared/src/survival.test.ts`. Modify `packages/shared/src/index.ts`, `packages/shared/src/i18n/ko.ts`, `en.ts`.

**Interfaces (Produces):**
- `SURVIVAL_HOURS = [1, 6, 24, 72, 168, 720] as const`, `type SurvivalHours`
- `survivalRange(band: number | null, hours: number): { min: number; max: number } | null` (확률 0~1. band 0~4가 아니면 null. `max = (1 - lo)^(hours/720)`, `min = (1 - hi)^(hours/720)`)
- `survivalText(band: number | null, hours: number): { kind: 'atLeast' | 'between' | 'atMost'; a: string; b?: string } | null` (퍼센트 문자열. 24시간 미만은 소수 2자리, 이상은 1자리. `atLeast`는 내림, `atMost`는 올림, `between`은 반올림)

- [ ] 테스트: 24시간에 band 0은 `atLeast 99.8`, band 1은 `between 99.6~99.8`, band 2는 `99.5~99.6`, band 3은 `99.3~99.5`, band 4는 `atMost 99.3`. 720시간에 band 0은 `atLeast 95.0`, band 4는 `atMost 80.0`. 1시간에 band 0은 `atLeast 99.99`. band null, 5, -1, NaN은 null.
- [ ] RED 확인 후 구현, `npx vitest run packages/shared` 통과.
- [ ] 문구 키 추가(조건 검색, 유지 추정, 방문자, 전체 리전, 대체 타입). `account.signOut`과 `tools.compare`는 삭제한다. 기존 i18n 키 일치 테스트가 통과해야 한다.

### Task 2: 테이블 저장소의 조건부 쓰기와 카운터

**Files:** Modify `packages/store/src/types.ts`, `memory.ts`, `dynamo.ts`, `keys.ts`, `contract.test.ts`, `dynamo.test.ts`, `keys.test.ts`.

**Interfaces (Produces):**
- `TableStore.putItemIfAbsent(pk, sk, attrs): Promise<boolean>` (키가 없을 때만 쓰고 true)
- `TableStore.addToItem(pk, sk, field, by, once?: Record<string, string | number>): Promise<number>` (숫자 속성에 더하고 새 값을 반환. `once`의 속성은 없을 때만 설정)
- 키: `PK_VISITOR_SEEN = 'V#seen'`, `PK_VISITOR_META = 'V#meta'`, `SK_VISITOR_TOTAL = 'total'`, `visitorOnlinePk(minute: number) = 'V#on#<minute>'`

- [ ] 계약 테스트(Memory): 두 번째 `putItemIfAbsent`는 false이고 첫 값을 유지한다. `addToItem`은 1, 2를 반환하고 `once`는 처음 값을 유지한다.
- [ ] Dynamo 테스트: `PutCommand`에 `ConditionExpression: 'attribute_not_exists(pk)'`, `ConditionalCheckFailedException`이면 false, 다른 오류는 던진다. `UpdateCommand`에 `ADD`와 `if_not_exists`, `ReturnValues: 'UPDATED_NEW'`.

### Task 3: 공개 전환과 주소별 요청 한도

**Files:** Modify `packages/api/src/config.ts`, `config.test.ts`, `app.ts`, `app.test.ts`. Create `packages/api/src/plugins/rateLimit.ts`, `rateLimit.test.ts`.

**Interfaces (Produces):**
- `Config.access: 'public' | 'login'` (`ACCESS`, 기본 `login`, 다른 값은 ConfigError). `public`이면 Cognito 값과 `PUBLIC_BASE_URL`을 요구하지 않는다.
- `clientAddress(request): string` (XFF 오른쪽에서 두 번째, 없으면 `request.ip`)
- `registerRateLimit(api, { limit: 240, windowSec: 60, now })` (넘으면 429, `retry-after`, `{ error: 'rate-limited' }`. 주소 20,000개를 넘으면 지난 창의 항목부터 지운다)
- 공개 방식: `/api/*`는 세션 없이 응답, `/api/me`는 등록하지 않는다(404), `/auth/login|callback|logout`은 `/`로 이동.

- [ ] 테스트: 공개 방식에서 쿠키 없이 `/api/status` 200, `set-cookie` 없음, `/auth/login` 302 `/`, `/api/me` 404. 로그인 방식은 기존 401 유지. 241번째 요청 429와 `retry-after`, 다음 창에서 200, XFF `a, b, c`의 주소는 `b`, 앞쪽 값만 바꿔도 같은 주소로 센다.

### Task 4: 상태와 시계열 응답의 재사용

**Files:** Modify `packages/api/src/routes/status.ts`, `routes/series.ts`, `routes/data.test.ts`. Create `packages/api/src/data/mask.ts`, `mask.test.ts`.

**Interfaces (Produces):**
- `maskIdentifiers(text: string): string` (12자리 숫자는 `<account>`, `arn:aws...`는 `<arn>`)
- `/api/status`: 30초 재사용(`cache-control: no-store` 유지), `jobs[].err`는 가린 문구.
- `/api/series`: 키는 정규화한 질의, 5분과 300건(가장 오래된 것부터 삭제). 재사용하지 못한 요청이 1분에 30건을 넘으면 429와 `retry-after`.

- [ ] 테스트: 30초 안의 두 번째 상태 요청은 테이블을 읽지 않고 31초 뒤에는 읽는다. 오류 문구의 계정 ID와 ARN이 가려진다. 같은 시계열 질의의 두 번째 요청은 테이블을 읽지 않는다. 서로 다른 31번째 질의는 429.

### Task 5: 방문자 집계 API

**Files:** Create `packages/api/src/data/presence.ts`, `presence.test.ts`, `packages/api/src/routes/presence.ts`. Modify `app.ts`, `routes/data.test.ts` 또는 새 `routes/presence.test.ts`.

**Interfaces (Produces):**
- `VISITOR_COOKIE = 'sm_visitor'`, 값 `v1.<issuedSec>.<32 hex>.<base64url hmac-sha256>`, 속성 HttpOnly, Secure, SameSite=Lax, Path `/api/presence`, Max-Age 1년.
- `createPresence({ table, key, now })` → `{ issue(): string; read(cookie): string | null (방문자 해시); beat(hash, address): Promise<void>; snapshot(): Promise<PresenceSnapshot> }`
- `PresenceSnapshot { active: number; total: number; since: number | null; asOf: number; windowSec: 90 }` (`shared/api.ts`에 타입 추가)
- `GET /api/presence`: 쿠키가 없거나 무효면 발급, 집계 반환. `POST /api/presence`: 헤더 `x-spot-monitor: 1` 필요, `sec-fetch-site`가 있으면 `same-origin`이어야 함(아니면 403 `cross-site`), 쿠키 없으면 400 `no-visitor`, 성공하면 집계 반환. 저장소 오류는 503 `presence-unavailable`과 `retry-after: 5`. 모두 `cache-control: no-store`.

- [ ] 테스트: 첫 `GET`은 쿠키를 설정하고 total 0. 그 쿠키의 `POST` 뒤 active 1, total 1. 같은 쿠키의 두 번째 `POST`는 total 1. 다른 쿠키는 total 2. 91초 뒤 active 0. 위조 쿠키 `POST`는 400이고 total 불변. 헤더 없는 `POST`는 403. 같은 주소의 31번째 새 방문자는 세지 않는다. 테이블이 던지면 503.

### Task 6: 조건 검색 로직

**Files:** Create `packages/web/src/views/find/finder.ts`, `finder.test.ts`, `copy.ts`, `copy.test.ts`.

**Interfaces (Produces):**
- `FindFilters { mode; vcpu: Range; memGiB: Range; gpuMemGiB: number | null; arch: 'any' | 'x86_64' | 'arm64'; regions: string[] (short, 빈 배열은 전체); maxBand: 0|1|2|3|null; minScore: number | null; hours: SurvivalHours; cap: number; sort: FindSort; sel: string[] }`, `FindSort = 'price' | 'vcpuPrice' | 'stable' | 'score' | 'savings' | 'type'`
- `parseFind(query): FindFilters`, `findToQuery(f): Record<string, string | null>`, `DEFAULT_FIND`
- `Candidate { key: '<type>@<short>'; spec; region: RegionInfo; summary: RegionSummary; price: number; perVcpu: number }`
- `buildCandidates(catalog, snapshots: Record<code, RegionSnapshot>, f): Candidate[]`, `sortCandidates(list, sort): Candidate[]`, `hasScores(list): boolean`, `MAX_SHOWN = 200`, `MAX_SELECTED = 20`
- `copy.ts`: `typeList(types)`, `karpenterRequirements(types)`, `asgOverrides(types)`, `scoreCommand({ types, regions: code[], cap })`, `selectedTypes(sel, catalog)`

- [ ] 테스트: 가격 없는 조합 제외, 아키텍처와 중단 빈도와 GPU 메모리와 리전 조건, 최소 점수는 점수 없는 후보 제외, 정렬 6가지(값 없는 후보는 뒤), 주소 왕복, Review Focus 5의 잘못된 값, 복사 형식의 정확한 문자열.

### Task 7: 조건 검색 화면

**Files:** Create `packages/web/src/views/find/FindView.tsx`, `FindView.module.css`, `FindView.test.tsx`, `FindForm.tsx`, `FindTable.tsx`, `PriceBands.tsx`, `TrendLines.tsx`, `CopyPanel.tsx`, `packages/web/src/components/CodeWindow.tsx`, `CodeWindow.module.css`, `CodeWindow.test.tsx`. Modify `App.tsx`, `components/TopBar.tsx`, 관련 테스트.

- `SCREENS`에 `{ path: '/find', label: 'nav.find' }`를 둘째로 추가한다.
- `PriceBands`: `ScatterChart`(`x` 시간당 가격, `y` 중단 빈도 구간의 줄, `highlight` 선택한 키, `onClick`으로 선택 전환. 설계 문서 4.4의 이유로 `BeeswarmChart`에서 바꿨다). `TrendLines`: `LineChart`(`series` 후보 이름, `colorMode="categorical"`).
- `CodeWindow`: 터미널 창 모양 코드 상자와 복사 버튼(`navigator.clipboard.writeText`, 성공하면 "복사됨").
- 선택자: `[data-view="find"]`, `tr[data-candidate]`, `input[name="sel"]`, `[data-chart="bands"]`, `[data-chart="trend"]`, `[data-copy]`.

- [ ] 테스트: 조건을 바꾸면 주소가 바뀌고 행이 바뀐다. 점수가 없으면 최소 점수와 점수순이 비활성이고 사유가 보인다. 행을 선택하면 복사 패널에 형식 4개가 보이고 3개 미만 안내가 보인다. 200행 초과 시 전체 수를 표시한다. 메뉴에 "조건 검색"이 있고 `/find`에서 화면이 열린다.

### Task 8: 현황 화면과 타입 화면

**Files:** Modify `views/status/ToolsRow.tsx`, `FilterBar.tsx`, `StatusView.tsx`, `market.ts`, `market/GroupBars.tsx`, `market/market.module.css`, `views/type/WatchRail.tsx`, 관련 테스트.

- 리전 선택: "전체"가 맨 앞(900px 미만에는 없음). 
- `FilterBar`에 `scoreless: boolean`: 점수가 없고 `minScore`가 없으면 select 비활성과 사유.
- `GroupChange`에 `types: string[]` 추가, `gpuTypeNames(types): string`(한 계열에 타입이 둘 이상이면 계열 이름, 하나면 타입 이름).
- `WatchRail` 탭 "대체 타입": vCPU와 메모리가 같고 화면의 리전이 제공하는 다른 타입, 가격순.

### Task 9: 웹의 공개 전환과 방문자 표시

**Files:** Modify `components/TopBar.tsx`, `App.tsx`, `components/StatusBar.tsx`, `StatusBar.module.css`, `pwa/swConfig.ts`, 관련 테스트. Create `packages/web/src/app/presence.ts`, `presence.test.ts`, `components/Visitors.tsx`, `Visitors.test.tsx`.

- 로그아웃 버튼과 `/api/me` 확인을 삭제한다.
- `usePresence(): { state: 'loading' | 'ok' | 'stale' | 'failed'; data: PresenceSnapshot | null; checkedAt: number | null }`: 시작할 때 `GET`, 그 뒤 화면이 보이고 온라인일 때 30초마다 `POST`.
- `Visitors`: 하단 상태 표시줄의 `details`. 요약 "현재 접속 N", "누적 방문 N", 펼치면 집계 기준.

### Task 10: e2e와 배포 스크립트

**Files:** Modify `packages/web/e2e/*.spec.ts`(새 `find.spec.ts`, `a11y.spec.ts`에 `/find` 추가), `infra/k8s/api.yaml`(`ACCESS=public`), `scripts/deploy.test.sh`, `scripts/verify-live.mjs`, `scripts/infra.test.mjs`.

### Task 11: 리뷰, 수정, 배포, 확인

- [x] `npm run check`, `npm run e2e` 통과.
- [x] 새 리뷰어 한 명의 전체 리뷰와 수정 한 번.
- [x] 배포 전 노드 배치 확인, 백필 Job 없음 확인, `scripts/deploy.sh image`, `scripts/deploy.sh manifests`, 배포 후 노드 배치 확인.
- [x] `node scripts/verify-live.mjs` 통과. 실패하면 이미지 `00335cd20cdf`와 이전 매니페스트로 되돌린다.
- [x] 배포 후 `X-Forwarded-For` 위치 확인: CloudFront를 거쳐 `/api/status`를 한도(Pod당 240건, Pod 두 개이면 480건)보다 많이 보내되 요청마다 `X-Forwarded-For` 앞쪽 값을 다르게 위조한다. 429가 반환되어야 하고, API Pod 로그의 `request limit reached` 줄에 적힌 `address`가 요청을 보낸 쪽의 공인 주소와 같아야 한다(주소는 화면에 가려서 확인하고 저장하지 않는다).
