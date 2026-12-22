# Spot Monitor 계획 5: 주소별 한도, 설명 검사, 용어 통일 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 계획 3과 4의 배포 뒤에 남은 항목을 고친다. 한 주소가 챗봇과 예측 설명의 하루 한도를 혼자 쓰지 못하게 하고, 설명의 `wording` 검사가 단서 표현을 거부하지 않게 하고, placement score의 한국어 표기를 하나로 맞추고, 한국어 문장에 남는 영어를 줄인다.

**Architecture:** 새 AWS 리소스와 스택 변경은 없다. 주소별 일일 한도는 API Pod의 메모리에서 센다(기존 `RateWindow`를 하루 길이의 창으로 쓴다). 설명 검사와 프롬프트는 `packages/forecast`와 `packages/api/src/chat/prompt.ts`의 문자열과 정규식이다. 화면 문구는 `packages/shared/src/i18n`의 두 파일이다. 예측을 끈 상태는 `scripts/deploy.sh`, `scripts/pause.sh`, `scripts/verify-live.mjs`가 같은 규칙으로 다룬다.

**Tech Stack:** 기존과 같다(TypeScript 7, Vitest 5, fastify 5, React 19, ztd-charts 0.14.0, bash 테스트). 새 의존성 없음.

**Spec:** `docs/superpowers/specs/2026-12-19-spot-monitor-design.md`, 그리고 계획 3과 4(`docs/superpowers/plans/2026-12-21-spot-monitor-plan-3-forecast.md`, `...-plan-4-chatbot.md`)의 한도와 문구 규칙. 이 계획의 "범위와 전제"가 그 위에 더하는 결정이다.

## 범위와 전제

**2026-12-21에 확인한 사실.**

- 챗봇 한도는 방문자당 10분에 30건, 주소당 10분에 90건(Pod마다 따로 셈), 하루 2,000건(테이블에서 셈)이다. 한 주소가 Pod 두 개에서 10분에 180건씩 보내면 두 시간 안에 하루 한도를 다 쓴다.
- 예측 설명 한도는 방문자당 시간에 10건과 하루 300건이며 둘 다 테이블에서 센다. 방문자는 쿠키로 구분하므로 쿠키를 버리는 클라이언트 하나가 300건을 쓸 수 있다.
- `wording` 검사(`보장|확실|반드시|guarantee`)는 운영에서 job의 9건 중 1건을 거부했고 그 호출은 과금됐다.
- 한국어 화면은 "placement score"를 16개 문구에, "확보 점수"를 6개 문구에 쓴다. 챗봇 프롬프트는 화면 단어를 "확보 점수"라고 알려 주고, 설명 모델은 스스로 "배치 점수"라고 썼다.
- 설명의 한국어 문장에 "History", "Region"이, 챗봇의 한국어 예측 답에 "(flat)", "(medium)", "(up)", "p50", "온디맨드"가 나왔다.
- 예측 차트(`ForecastChart`)가 스크린 리더용 숨은 표에 필드 이름 `t`, `value`, `low`, `high`를 컬럼 이름으로 쓴다.
- `deploy.sh forecast --off`는 서빙 Pod만 0으로 줄이고 CronJob `spot-monitor-forecast`는 그대로 둔다. 그 뒤 job은 매시간 10분을 기다린 뒤 실패한다.
- 방문자 쿠키는 `sm_visitor` 하나이고, 방문 집계 패널의 "집계 기준"에 쿠키를 쓴다는 문장이 이미 있다(`visitors.basis.total`).

**이 계획이 정한 것.** 사용자가 2026-12-21에 항목 전체를 승인했고 값은 정하지 않았다. 아래는 내 선택이며 문자열과 설정 값이라 나중에 바꾸기 쉽다.

1. 주소별 일일 한도는 WAF가 아니라 API에 둔다. 챗봇은 주소당 UTC 하루 200건(`CHAT_PER_ADDRESS_DAY`), 설명은 주소당 UTC 하루 20건(`FORECAST_PER_ADDRESS_DAY`)이다. Pod마다 따로 세므로 Pod 두 개에서는 실제 상한이 400건과 40건이고(하루 한도의 20%와 13%) Pod가 다시 시작하면 0부터 센다. 주소를 테이블에 저장하지 않으려고 메모리에서 센다.
2. 주소 한도로 거부된 챗봇 질문은 기존 사유 `daily-limit`(문구 "오늘 받을 수 있는 질문 수를 모두 사용했습니다")과 UTC 자정까지의 `retry-after`로 답한다. 설명은 새 사유 `limit-address`를 쓴다(기존 두 문구는 숫자와 시각이 맞지 않는다).
3. `wording` 검사는 단서 표현을 지운 뒤에 약속 단어를 찾는다. 통과: "불확실", "불확실성", "확실하지 않", "확실치 않", "보장하지 않", "보장되지 않", "보장할 수 없", "not guaranteed", "no guarantee", "cannot guarantee", "cannot be guaranteed". 거부는 그대로: "확실합니다", "확실히", "반드시", "보장합니다", "guaranteed to", "guarantees".
4. placement score의 한국어 화면 표기는 "placement score"로 맞춘다(AWS 기능 이름이고 16개 문구가 이미 쓴다). 표 머리글처럼 좁은 자리는 다른 화면과 같이 "점수"로 쓴다. 챗봇과 설명도 "placement score"로 쓴다.
5. 한국어 문장의 영어는 프롬프트로 줄인다. 설명은 "리전", "이력", "중단 빈도"를 쓰고, 챗봇은 방향을 "상승, 보합, 하락", 신뢰도를 "높음, 보통, 낮음", p50을 "중앙값", p10부터 p90을 "범위"로 쓴다. 검사를 추가하지 않는다(거부된 호출도 과금된다).
6. 예측 차트의 숨은 표 컬럼 이름을 화면 언어로 쓴다. 다른 차트 8개의 숨은 표(`t`, `v`, `az` 등)는 이 계획에서 바꾸지 않는다.
7. 쿠키 안내는 방문 집계 패널의 "집계 기준"에 한 문장을 더하고, 쿠키가 없어 거부된 챗봇과 설명의 문구가 쿠키를 말하게 한다. 배너나 동의 버튼은 두지 않는다.
8. 미룬 사소한 항목 가운데 여섯 건을 고친다. 계획 3의 L300과 L305(예측을 끈 상태), L304(빈 `FORECAST_PER_DAY`), L309(백테스트 표본 문구), 계획 4의 M4(쿠키 문구, 7번에 포함), M6(surrogate pair), M7(일일 항목의 TTL). 나머지 14건과 계획 1부터 2b의 76건은 바꾸지 않는다.
9. 프롬프트를 바꾸므로 실제 모델로 다시 측정한다. Sonnet 5.5 설명 8건 이하(약 0.08 USD), Haiku 5.5 질문 10건 이하(약 0.02 USD). 개발 기계에서 Bedrock을 직접 부른다.
10. commit, 배포, Cognito와 모델 사본과 worktree의 삭제는 이 계획에 없다. 구현과 검증 뒤에 사용자에게 한 번에 묻는다.

## Global Constraints

- 저장소에 계정 ID, ARN, CloudFront 주소를 쓰지 않는다(`scripts/check-identifiers.sh`가 검사한다).
- 화면 문구: 이모지, 가운데점, 엠대시, 화살표를 쓰지 않는다. 추정은 "추정"이라고 쓴다. 지어낸 숫자를 쓰지 않는다. "계열", "오픈웨이트", "양자화", "선택"을 쓴다.
- 차트는 `animate={false}`, `ariaLabel`, `data-chart`를 유지하고 색은 `chartTheme`에서만 가져온다.
- 코드 주석과 테스트 이름은 영어(저장소 관례), 화면 문구는 `ko.ts`와 `en.ts`에 같은 키로 둔다.
- 공유 클러스터 `icn-eks-01`에는 이 계획에서 아무것도 적용하지 않는다. 스크립트 테스트는 가짜 kubectl로만 실행한다.
- commit하지 않는다(사용자가 요청할 때만).
- 모든 task는 TDD로 진행하고 끝에 `npm run check`가 통과해야 한다.

## Review Focus

1. 주소를 알 수 없는 요청(로컬 실행, `x-forwarded-for` 값이 하나뿐)이 모두 한 주소로 세어져 하루 한도에 일찍 걸리는지. 기대: 개발 서버와 e2e가 한도에 걸리지 않는다(e2e 서버의 값은 기본값이고 e2e 질문 수는 그보다 적다).
2. 저장된 설명을 다시 받는 요청(캐시 적중)이 주소 한도를 쓰거나 주소 한도에 거부되는지. 기대: 모델을 부르지 않는 요청은 세지 않고 거부하지 않는다.
3. 단서와 약속이 한 문장에 같이 있는 설명("불확실하지만 반드시 내려갑니다"). 기대: `wording`으로 거부한다.
4. `pause.sh off`나 `deploy.sh manifests`가 예측을 끈 상태에서 forecast CronJob을 다시 켜는지. 기대: 서빙 Pod가 0이고 pause 기록이 없으면 CronJob은 중지된 채로 남는다.
5. UTC 날짜가 바뀌는 순간의 주소 한도. 기대: 새 날의 첫 질문은 통과하고 `retry-after`는 1초 이상이다.

---

### Task 1: 챗봇의 주소별 일일 한도

**Files:**
- Modify: `packages/api/src/config.ts`, `packages/api/src/chat/limits.ts`, `infra/k8s/api.yaml`
- Test: `packages/api/src/config.test.ts`, `packages/api/src/chat/limits.test.ts`, `scripts/infra.test.mjs`(매니페스트의 이름을 검사하면)

**Interfaces:**
- Produces: `Config['chat'].perAddressDay: number`(기본 200, `CHAT_PER_ADDRESS_DAY`, 1에서 1,000,000의 정수), `CHAT_DEFAULTS.perAddressDay`.

- [ ] **Step 1: 실패하는 테스트.** `limits.test.ts`: (a) `perAddressDay: 3`, 방문자를 매번 바꾼 같은 주소의 네 번째 질문은 `{ ok: false, reason: 'daily-limit', retryAfterSec: <UTC 자정까지의 초> }`이고 테이블의 `questions`는 3이다. (b) 다른 주소는 통과한다. (c) 시각을 다음 UTC 날로 옮기면 같은 주소가 통과한다. (d) 10분 창이 먼저 찬 주소는 `rate-limited`를 받는다(순서). (e) 자정 1초 전의 거부는 `retryAfterSec`가 1이다. `config.test.ts`: 기본 200, `CHAT_PER_ADDRESS_DAY=50`은 50, `0`과 `abc`는 `ConfigError`.
- [ ] **Step 2: 실패 확인.** `npx vitest run packages/api/src/chat/limits.test.ts packages/api/src/config.test.ts` → 새 테스트가 FAIL.
- [ ] **Step 3: 구현.** `createChatLimits`에 `new RateWindow({ limit: chat.perAddressDay, windowSec: DAY_SEC, now })`를 두고, 10분 창 검사 뒤와 `fullDay` 검사 앞에서 `full(address)`이면 `daily-limit`으로 거부한다. 통과한 질문은 다른 창과 같은 자리에서 `hit(address)`한다. 함수 위 주석의 순서 설명을 고친다.
- [ ] **Step 4: 통과 확인.** 같은 명령 → PASS. `npx vitest run packages/api` → 모두 PASS(`Config`를 손으로 만드는 테스트는 `CHAT_DEFAULTS`를 쓰므로 필드가 따라온다).
- [ ] **Step 5: 매니페스트.** `infra/k8s/api.yaml`의 `CHAT_PER_DAY` 옆에 `CHAT_PER_ADDRESS_DAY` "200"을 둔다. `node --test scripts/infra.test.mjs` → PASS.

### Task 2: 예측 설명의 주소별 일일 한도

**Files:**
- Modify: `packages/shared/src/api.ts`(`ExplainResponse['refused']`), `packages/forecast/src/limits.ts`(`reserve`의 사유 타입), `packages/forecast/src/run.ts`(결과 타입), `packages/api/src/config.ts`, `packages/api/src/routes/forecast.ts`, `packages/api/src/app.ts`, `packages/shared/src/i18n/ko.ts`, `en.ts`, `infra/k8s/api.yaml`
- Test: `packages/api/src/routes/forecast.test.ts`, `packages/api/src/config.test.ts`, `packages/web/src/views/forecast/ForecastView.test.tsx`

**Interfaces:**
- Consumes: `RateWindow`(`full`, `hit`, `release`), `clientAddress(request)`.
- Produces: `Config['forecast'].perAddressDay: number`(기본 20, `FORECAST_PER_ADDRESS_DAY`, 1에서 100,000), 사유 `'limit-address'`, 문구 키 `forecast.refused.limit-address`.

- [ ] **Step 1: 실패하는 테스트.** `routes/forecast.test.ts`: (a) `perAddressDay: 2`에서 쌍을 바꿔 가며 같은 주소(방문자는 매번 다름)가 보낸 세 번째 POST는 `refused: 'limit-address'`, `made: false`이고 설명기 호출 수는 2, 테이블의 그날 횟수는 2다. (b) 그 주소가 이미 설명이 저장된 쌍을 요청하면 `refused: null`, `made: false`로 저장된 설명을 받는다. (c) 과금되지 않은 실패(`billed: false`)는 주소의 자리를 돌려준다(그 뒤 두 번이 더 통과). (d) 다른 주소는 통과한다. `ForecastView.test.tsx`: `refused: 'limit-address'` 응답에 `forecast.refused.limit-address` 문구가 보인다.
- [ ] **Step 2: 실패 확인.** `npx vitest run packages/api/src/routes/forecast.test.ts packages/web/src/views/forecast` → FAIL.
- [ ] **Step 3: 구현.** `routes/forecast.ts`에 `addressDays`(`RateWindow`, 하루 창)를 두고 `runExplain`에 넘기는 `limits`를 요청마다 감싼다. `reserve`: 주소가 찼으면 테이블을 건드리지 않고 `{ ok: false, reason: 'limit-address' }`, 아니면 원래 `reserve`가 통과했을 때만 `hit`. `release`: 원래 `release` 뒤에 주소의 자리도 돌려준다. `usage`와 `visitorLeft`는 그대로 넘긴다. 문구: ko "이 네트워크 주소의 오늘 설명 한도를 다 썼습니다. 내일(UTC) 다시 실행할 수 있습니다", en "This network address has used up today's explanations. They can be run again tomorrow (UTC)".
- [ ] **Step 4: 통과 확인.** 같은 명령과 `npx vitest run packages/forecast packages/collector` → PASS(job은 방문자 null로 원래 `limits`를 쓴다).
- [ ] **Step 5: 매니페스트.** `FORECAST_PER_ADDRESS_DAY` "20"을 API Deployment에 둔다.

### Task 3: `wording` 검사와 설명 프롬프트

**Files:**
- Modify: `packages/forecast/src/explain.ts`
- Test: `packages/forecast/src/explain.test.ts`

- [ ] **Step 1: 실패하는 테스트.** 검사 함수에 대해: 통과해야 하는 문장 11개("범위가 넓어 불확실성이 큽니다", "예측은 불확실합니다", "추정이며 확실하지 않습니다", "확실치 않습니다", "가격을 보장하지 않습니다", "보장되지 않는 추정입니다", "보장할 수 없습니다", "This is an estimate and not guaranteed", "There is no guarantee", "The forecast cannot guarantee it", "It cannot be guaranteed")와 `wording`으로 거부해야 하는 문장 7개("확실합니다", "확실히 낮습니다", "반드시 내려갑니다", "가격을 보장합니다", "guaranteed to fall", "It guarantees a lower price", "불확실하지만 반드시 내려갑니다"). 프롬프트: `SYSTEM`에 "불확실"이 허용 예로 있고 "리전", "이력", "중단 빈도", "placement score"가 한국어 단어 규칙에 있다.
- [ ] **Step 2: 실패 확인.** `npx vitest run packages/forecast/src/explain.test.ts` → 통과 문장 쪽이 FAIL.
- [ ] **Step 3: 구현.** `CAVEAT` 정규식으로 단서 표현을 지운 문자열에 `PROMISE`를 적용한다. `SYSTEM`의 약속 문장을 "보장, 확실, 반드시, guarantee로 결과를 약속하지 않는다. 예측이 불확실하다는 말(불확실, 확실하지 않습니다, not guaranteed)은 써도 된다. 범위가 넓다고 말하는 쪽이 더 분명하다"는 뜻의 영어 문장으로 바꾸고, Korean 줄에 "Region은 리전, history는 이력, interruption은 중단 빈도로 쓰고 placement score, Spot, On-Demand, AZ는 그대로 쓰며 다른 영어 단어는 쓰지 않는다"를 더한다.
- [ ] **Step 4: 통과 확인.** `npx vitest run packages/forecast` → PASS.

### Task 4: placement score 표기 통일과 챗봇의 한국어 단어

**Files:**
- Modify: `packages/shared/src/i18n/ko.ts`(6개 문구), `packages/api/src/chat/prompt.ts`(`LANGUAGE.ko`)
- Test: `packages/api/src/chat/prompt.test.ts`, `packages/web/src/views/find/FindView.test.tsx`, `packages/web/src/views/status/StatusView.test.tsx`, `scripts/verify-lib.test.mjs`, `packages/shared`의 i18n 테스트

- [ ] **Step 1: 실패하는 테스트.** i18n 테스트: `ko.ts`의 어떤 값에도 "확보 점수"와 "배치 점수"가 없다. `prompt.test.ts`: 한국어 블록에 "확보 점수"가 없고 "placement score", "상승", "보합", "하락", "중앙값", "On-Demand"가 있으며 캐시되는 `RULES`는 바뀌지 않는다(기존 해시나 길이 테스트 유지). 기존 테스트의 기대 문자열을 새 문구로 고친다.
- [ ] **Step 2: 실패 확인.** `npx vitest run packages/shared packages/api/src/chat/prompt.test.ts` → FAIL.
- [ ] **Step 3: 구현.** `find.minScore` "최소 점수", `find.sort.score` "점수순", `find.col.score` "점수", `find.noScores` "이 조건의 후보에는 수집한 점수가 없습니다", `chart.scores.title` "GPU 모델별 placement score", `chat.example.2` "g6e.xlarge의 리전별 Spot 가격과 placement score 비교". `LANGUAGE.ko`: "placement score is 확보 점수"를 빼고 "Keep placement score, Spot, On-Demand ... in Latin letters as they are (점수 for short where the context is clear); never 온디맨드"와 예측 단어 문장을 더한다.
- [ ] **Step 4: 통과 확인.** `npx vitest run packages/shared packages/api packages/web` → PASS. `node --test scripts/verify-lib.test.mjs` → PASS.

### Task 5: 예측 차트의 숨은 표 컬럼 이름

**Files:**
- Modify: `packages/web/src/views/forecast/ForecastChart.tsx`, `packages/web/src/views/forecast/ForecastCard.tsx`(호출부), `ko.ts`, `en.ts`
- Test: `packages/web/src/views/forecast/ForecastView.test.tsx` 또는 새 `ForecastChart.test.tsx`

**Interfaces:**
- Produces: 문구 키 `forecast.col.time`("시각", "Time"), `forecast.col.price`("Spot 가격", "Spot price"), `forecast.col.score`("placement score"), `forecast.col.low`("하한(추정)", "Low (estimate)"), `forecast.col.high`("상한(추정)", "High (estimate)").

- [ ] **Step 1: 실패하는 테스트.** 한국어로 렌더링한 가격 차트의 표 머리글에 "시각", "Spot 가격", "하한(추정)", "상한(추정)"이 있고 "value", "low", "high"가 없다. 영어 화면은 영어 이름이다.
- [ ] **Step 2: 실패 확인.** `npx vitest run packages/web/src/views/forecast` → FAIL.
- [ ] **Step 3: 구현.** `ForecastChart`가 `columns: { time, value, low, high }`를 받아 행의 키를 그 이름으로 바꿔 `LineChart`에 넘긴다(`x`, `y`, `lower`, `upper`도 같은 이름). `rows.ts`의 `ForecastRow`는 그대로 둔다.
- [ ] **Step 4: 통과 확인.** 같은 명령 → PASS.

### Task 6: 쿠키 안내와 작은 수정 네 건

**Files:**
- Modify: `ko.ts`, `en.ts`, 방문 집계 패널 컴포넌트(`visitors.basis.*`를 표시하는 파일), `packages/web/src/views/chat/chatStore.ts`, `packages/api/src/chat/limits.ts`, `packages/collector/src/deps.ts`
- Test: 각 파일의 기존 테스트 파일

- [ ] **Step 1: 실패하는 테스트.** (a) 방문 집계 패널에 `visitors.basis.cookie` 문장이 보인다. (b) `chat.error.no-visitor`와 설명의 pass 실패 문구가 "쿠키"를 말한다(ko), "cookies"(en). (c) `forecast.accuracy.backtest` 문구가 한 예측 시점의 표본임을 말한다. (d) `chatStore`: 1,500번째 자리에 surrogate pair가 걸친 답을 저장하면 저장된 글이 짝 없는 surrogate로 끝나지 않는다. (e) `limits.test.ts`: 일일 항목의 `addToItem`이 `ttl`(그날로부터 90일)을 넘긴다. (f) collector `deps` 테스트: `FORECAST_PER_DAY=''`는 300이다.
- [ ] **Step 2: 실패 확인.** 해당 테스트 파일 실행 → FAIL.
- [ ] **Step 3: 구현.** 문구: `visitors.basis.cookie` ko "쿠키는 sm_visitor 하나이고 방문 집계와 챗봇, 예측 설명의 사용 한도 확인에만 씁니다. 관심 타입, 언어, 테마, 대화는 이 브라우저에만 저장합니다"(코드로 사실인지 먼저 확인한다). `chat.error.no-visitor` ko "방문 확인이 되지 않아 질문을 보내지 못했습니다. 이 사이트의 쿠키를 허용한 뒤 페이지를 새로 고쳐 주세요". `forecast.accuracy.backtest` ko "{horizon}: 백테스트 표본 {n}개 포함(한 예측 시점 기준)". 나머지는 테스트가 정한 대로.
- [ ] **Step 4: 통과 확인.** `npx vitest run packages/web packages/api packages/collector packages/shared` → PASS.

### Task 7: 예측을 끈 상태를 스크립트가 같은 규칙으로 다룬다

**Files:**
- Modify: `scripts/deploy.sh`, `scripts/pause.sh`, `scripts/verify-live.mjs`, `scripts/verify-lib.mjs`
- Test: `scripts/deploy.test.sh`, `scripts/verify-lib.test.mjs`, `scripts/verify-live.test.mjs`

**규칙:** forecast CronJob은 pause 중이거나 서빙 Deployment의 Pod 수가 0이면 중지 상태다.

- [ ] **Step 1: 실패하는 테스트.** `deploy.test.sh`(가짜 kubectl): (a) `forecast --off`가 CronJob `spot-monitor-forecast`를 `suspend: true`로 patch한다. (b) pause가 아닐 때 `forecast`가 끝에서 `suspend: false`로 patch하고 pause 중이면 하지 않는다. (c) 서빙 Pod가 0이고 pause 기록이 없을 때 `pause.sh off`가 forecast CronJob만 중지된 채로 두고 그 사실을 한 줄로 알린다. (d) 서빙 Pod가 0일 때 `manifests`가 적용한 뒤 forecast CronJob을 다시 중지한다. `verify-lib.test.mjs`: CronJob이 중지되고 서빙 Pod가 0이면 forecast 점검들이 문제 없음으로 끝나고 SKIP 한 줄을 낸다.
- [ ] **Step 2: 실패 확인.** `bash scripts/deploy.test.sh`와 `node --test scripts/verify-lib.test.mjs` → 새 테스트 FAIL.
- [ ] **Step 3: 구현.** 규칙을 `deploy.sh`와 `pause.sh`에 각각 한 함수로 둔다. `verify-live.mjs`는 CronJob의 `spec.suspend`와 Deployment의 `spec.replicas`를 읽어 둘 다 꺼짐이면 `- [SKIP] the checks of the forecast serving and job: the forecast is switched off (scripts/deploy.sh forecast --off)`를 한 번 출력한다.
- [ ] **Step 4: 통과 확인.** `npm run check` → exit 0.

### Task 8: 실제 모델로 다시 측정하고 전체 검증

- [ ] **Step 1:** `npm run check` → exit 0. `npm run e2e` → 모두 통과.
- [ ] **Step 2:** `scripts/explain-check.mjs`로 Sonnet 5.5 설명을 8건 이하 실행한다. 기대: 모두 네 검사를 통과하고 한국어 문장에 "History", "Region", "배치 점수", "확보 점수"가 없다. 실패는 기록하고 프롬프트를 한 번만 고친다.
- [ ] **Step 3:** `scripts/chat-measure.mjs`로 Haiku 5.5 한국어 질문을 10건 이하 실행한다(예측 질문 3건 포함). 기대: "(flat)", "(up)", "p50", "온디맨드", "확보 점수"가 없다.
- [ ] **Step 4:** ledger에 호출 수, 토큰, 비용을 적는다.
