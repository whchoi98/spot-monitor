# Spot Monitor 계획 6: 구조 화면 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `/architecture`에 구조와 흐름, 예측 모델의 원리, 예측 정확도, 설계 선택을 설명하는 화면을 추가한다.

**Architecture:** 그림의 자료(구성 요소, 선, 흐름의 단계)는 순수한 데이터 파일이고 `ArchMap`이 이를 SVG로 그린다. 재생 상태는 훅 하나(`usePlayer`)가 맡고 구조 그림과 모델 그림이 함께 쓴다. 값은 기존 API 세 개를 `useResource`로 읽는다.

**Tech Stack:** 기존과 같다(TypeScript 7, React 19, CSS Modules, Vitest 5, Playwright, axe). 새 의존성 없음.

**Spec:** `docs/superpowers/specs/2026-12-22-spot-monitor-architecture-screen-design.md`

**실행 방식:** 사용자가 구현과 테스트까지 진행하라고 했으므로 이 세션에서 순서대로 실행한다. commit과 push는 사용자가 같은 날 따로 요청했다. 운영 배포는 완성된 화면을 보고 사용자가 정한다.

## Global Constraints

- 화면 문구는 `packages/shared/src/i18n/ko.ts`와 `en.ts`에만 둔다. 키는 `arch.`로 시작한다. 한국어에 `가중치|실측|프런트엔드|오리건|—|·|→`와 `확보 점수|배치 점수`를 쓰지 않고, 영어에 한글과 `—`를 쓰지 않는다.
- 화면에 계정 정보, 주소, 클러스터와 버킷과 테이블 이름, 남용 방지 한도, 검증 헤더를 적지 않는다.
- 색, 글자 크기, 간격은 `tokens.css`의 변수만 쓴다. 글의 줄 높이는 4px의 배수다.
- 심각한 axe 위반이 없고, 360/768/1280/1760px에서 페이지가 옆으로 넘치지 않는다.
- 외부 호출과 AWS 변경이 없다. 새 API 경로가 없다.

## Review Focus

- `/api/status`가 실패하거나 작업이 한 번도 성공하지 않음: 그림과 설명은 그대로 보이고 현재 값만 빠진다. (Task 3)
- 예로 든 타입의 예측이 없음(404, `price: null`): 모델 그림은 예시 모양으로 표시하고 그 사실을 적는다. 정확도에는 평가할 예측이 없다고 적는다. (Task 5, 6)
- 이력이 14일보다 짧거나 값이 전혀 변하지 않음: 좌표에 `NaN`이 없다. (Task 5)
- 주소의 `flow` 값이 없는 이름임: 첫 흐름을 표시한다. (Task 4)
- 재생하는 동안 흐름을 바꾸거나 화면을 떠남: 재생이 멈추고 남은 타이머가 없다. (Task 2)

---

### Task 1: 그림의 자료 (`map.ts`, `icons.ts`)

**Files:** Create `packages/web/src/views/arch/map.ts`, `map.test.ts`, `icons.ts`, `packages/web/src/assets/aws/*.svg`

**Produces:**
- `type NodeId`(16개), `type EdgeId`(19개)
- `NODES: Record<NodeId, { x: number; y: number }>`, `NODE_W`, `NODE_H`, `MAP_W`, `MAP_H`, `ZONES`
- `EDGES: Record<EdgeId, { from: NodeId; to: NodeId; points: Array<[number, number]> }>`
- `edgePath(points, radius): string`, `arrowHead(points, end: 'start' | 'end'): string`
- `ICONS: Record<NodeId, string>`(data URI)

- [ ] 실패하는 테스트: 구성 요소가 서로 겹치지 않고 그림 안에 있다. 모든 선의 처음과 끝이 `from`과 `to`의 테두리 위에 있고, 선분은 수평이나 수직이며, 다른 구성 요소의 상자를 지나지 않는다. `edgePath`는 꺾인 곳마다 곡선이 있고 짧은 선분에서 반지름을 줄인다.
- [ ] 실패를 확인하고, 구현하고, 통과를 확인한다: `npx vitest run --project web packages/web/src/views/arch/map.test.ts`

### Task 2: 흐름의 자료와 재생 (`flows.ts`, `usePlayer.ts`)

**Files:** Create `flows.ts`, `flows.test.ts`, `usePlayer.ts`, `usePlayer.test.tsx`

**Consumes:** Task 1의 `NodeId`, `EdgeId`, `EDGES`
**Produces:**
- `type FlowId = 'view' | 'collect' | 'forecast' | 'chat'`, `FLOW_IDS`, `flowOf(value: string | null): FlowId`
- `type EdgeDir = 'fwd' | 'back' | 'both'`, `interface FlowStep { id: string; nodes: NodeId[]; edges: Partial<Record<EdgeId, EdgeDir>> }`, `FLOWS: Record<FlowId, FlowStep[]>`
- `litOf(flow: FlowId, step: number | null): { nodes: Set<NodeId>; edges: Map<EdgeId, EdgeDir> }`. `null`이면 흐름 전체이고, 두 방향으로 쓰인 선은 `both`다.
- `usePlayer(count: number, dwellMs?: number): { step: number | null; playing: boolean; pick(i: number): void; clear(): void; toggle(): void }`

- [ ] 실패하는 테스트: 켜진 선의 양 끝 구성 요소가 그 단계의 `nodes`에 있다. 모든 구성 요소와 선이 적어도 한 흐름에 나온다. 화면 조회 흐름은 `chronos`와 `bedrock`을 켜지 않는다. `flowOf('x')`와 `flowOf('constructor')`는 `view`다.
- [ ] 실패하는 테스트: `toggle()`은 0단계부터 시작하고 `dwellMs`마다 다음 단계로 가고 마지막 단계에서 멈춘다. 마지막 단계에서 다시 누르면 처음부터다. `pick`은 재생을 멈추고, 같은 단계를 다시 고르면 풀린다. 언마운트 뒤 타이머가 없다.
- [ ] 구현하고 통과를 확인한다.

### Task 3: 현재 값과 상수 (`live.ts`, `facts.ts`)

**Files:** Create `live.ts`, `live.test.ts`, `facts.ts`, `facts.test.ts`

**Produces:**
- `liveTimes(status: StatusResponse | null): { prices: number | null; forecast: number | null; series: number | null }`. `prices`는 네 리전 가운데 가장 오래된 성공 시각이고 한 리전이라도 없으면 `null`이다.
- `FACTS`: `pricesMin 10`, `scoresMin 30`, `advisorHours 6`, `forecastMinute 25`, `chunk 1024`, `patch 16`, `layers 24`, `quantiles 103`, `paramsM 473`, `fileMB 947`, 그리고 공용 상수에서 계산한 `contextDays`, `contextSteps`, `contextPatches`, `horizonDays`, `horizonSteps`

- [ ] 실패하는 테스트: `FACTS`가 `infra/k8s/cronjobs.yaml`의 schedule, `packages/collector/src/config/forecast.json`의 `chunk`, 공용 상수와 같다. `contextPatches`는 135다. `serving/chronos/models.json`의 `base.name`이 `chronos-3-base`다.
- [ ] 구현하고 통과를 확인한다.

### Task 4: 구조와 흐름 패널 (`ArchMap.tsx`, `Steps.tsx`, `FlowPanel.tsx`)

**Files:** Create 세 컴포넌트, `ArchView.tsx`, `ArchView.module.css`, `ArchView.test.tsx`; Modify `ko.ts`, `en.ts`, `App.tsx`, `TopBar.tsx`와 두 테스트

**Consumes:** Task 1~3
**Produces:**
- `Steps({ steps: Array<{ id; title; value; text; chips? }>, player, label })`: 단계 버튼 목록과 설명 칸. 가장 긴 설명의 높이를 미리 차지해 단계가 바뀌어도 아래가 움직이지 않는다.
- `ArchView()`: `data-view="arch"`

- [ ] 실패하는 테스트: `/architecture`의 제목과 메뉴, 메뉴 순서의 마지막이 "구조". 흐름을 고르면 주소가 `?flow=forecast`가 되고 `[data-node="chronos"]`가 켜진다. 단계를 누르면 그 단계의 구성 요소만 켜지고 설명이 나온다. `?flow=nope`는 화면 조회다. 상태 API가 실패해도 그림이 있고 현재 값이 없다. 움직임 끄기 버튼이 `data-motion="off"`로 바꾼다. 화면이 부르는 API는 GET뿐이다.
- [ ] 실패하는 테스트(문구): `arch.` 문구에 계정 번호 형식, `cloudfront.net`, `icn-eks`, `X-Origin`이 없다. 흐름의 모든 단계에 제목, 값, 설명 키가 있다.
- [ ] 구현하고 통과를 확인한다.

### Task 5: 모델의 원리 (`modelFigure.ts`, `ModelPanel.tsx`)

**Files:** Create `modelFigure.ts`, `modelFigure.test.ts`, `ModelPanel.tsx`

**Produces:**
- `figureOf(o: { history: readonly SeriesPoint[]; forecast: SeriesForecast; generatedAt: number } | null): Figure`. `Figure`는 `{ real: boolean; line: string; points: Array<[number, number]>; patches: Array<{ x: number; w: number }>; band: string; mid: string; ends: { low; mid; high } }`. 이력은 마지막 336시간이고 묶음은 최대 21개다.
- 예로 든 타입은 `g6e.4xlarge`, 리전은 `HOME_REGION`, AZ는 `defaultAz`다.

- [ ] 실패하는 테스트: 336시간의 이력은 묶음 21개다. 40시간의 이력은 오른쪽 끝부터 묶음 3개이고 첫 묶음은 짧다. 값이 변하지 않아도 좌표가 유한하다. `null`이면 `real`이 `false`이고 그림은 있다.
- [ ] 구현하고 통과를 확인한다.

### Task 6: 정확도와 설계 선택 (`accuracy.ts`, `AccuracyPanel.tsx`, `ChoicesPanel.tsx`)

**Produces:** `accuracyGroups(summary: ForecastSummary | null): Array<{ kind: 'price' | 'score'; horizon: Horizon; n: number; scope: 'own' | 'group'; bars: Array<{ id: 'model' | 'prev' | 'avg7'; pct: number; share: number }>; verdict: 'better' | 'worse' | 'same' }>`. `verdict`는 화면에 표시하는 소수 첫째 자리로 비교하고 가장 작은 단순 예측과 비교한다.

- [ ] 실패하는 테스트: 모델 1.1, 직전 1.7, 평균 5.4는 `better`. 모델 14.1, 직전 13.3은 `worse`. 1.04와 1.01은 표시가 같아 `same`. 표본 0은 빠진다. 가장 큰 오차의 `share`가 1이고 모든 오차가 0이면 `share`는 0이다.
- [ ] 구현하고 통과를 확인한다.

### Task 7: 화면 검사

**Files:** Create `packages/web/e2e/arch.spec.ts`; Modify `a11y.spec.ts`, `layout.spec.ts`, `scripts/verify-live.mjs`와 그 테스트

- [ ] `a11y.spec.ts`의 `SCREENS`와 `layout.spec.ts`의 경로에 `/architecture`를 추가한다.
- [ ] `arch.spec.ts`: 두 언어에서 그림의 글이 상자를 넘지 않는다. 재생하는 동안 단계 목록 아래의 위치가 변하지 않는다. 360px에서 단계를 고르면 켜진 구성 요소가 보이는 범위에 들어온다. 움직임 줄이기 설정에서 점이 움직이지 않는다. 브라우저 오류와 CSP 위반이 없다.
- [ ] 전체 검사: `npm run check`와 `npx playwright test`(빌드 뒤)를 나눠 동시에 실행한다. 밝은 테마와 어두운 테마, 1440px과 390px의 화면을 눈으로 확인한다.
