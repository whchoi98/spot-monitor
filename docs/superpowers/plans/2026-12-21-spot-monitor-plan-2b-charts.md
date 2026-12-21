# Spot Monitor 계획 2b: 차트 보강과 작은 수정 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 표만으로 읽기 어려운 비교 네 가지를 ztd-charts 차트로 추가하고, 값의 단위 표기와 첫 모델 수집에서 찾은 크기 집계 두 건을 고친다.

**Architecture:** 새 API와 새 수집 작업은 없다. 차트는 이미 받아 둔 응답(리전 스냅샷, 인스턴스 카탈로그, 모델 카탈로그, `/api/series`)에서 브라우저가 계산한다. 차트마다 데이터를 만드는 순수 함수 하나와 그 함수를 표시하는 컴포넌트 하나를 둔다. 수집기 수정은 `hf.ts`의 크기 함수 두 개다. 스택 변경은 없다.

**Tech Stack:** 기존과 같다(TypeScript 7, Vitest 5, React 19, ztd-charts 0.14.0, CSS Modules, Playwright, axe). 새 의존성 없음.

**Spec:** `docs/superpowers/specs/2026-12-19-spot-monitor-design.md` 12장("화면별 차트 종류"는 구현 단계에서 정한다), 6.2, 6.3. 화면 언어는 `docs/superpowers/specs/2026-12-19-spot-monitor-stock-dashboard-ui-design.md`를 따른다.

## 범위와 전제

**2026-12-21에 확인한 사실.**

- ztd-charts 0.14.0은 `CandlestickChart`(`open`, `high`, `low`, `close`, `ma`, `upColor`, `downColor`), `Heatmap`(`x`, `y`, `value`, `showValues`, `colorCenter`, `legendLabels`), `DumbbellChart`(`label`, `start`, `end`, `labels`, `sort`, `zero`), `BarChart`(`annotations`의 `line`은 세로 막대에만 표시)를 제공한다. 지금 화면은 `LineChart`, `ScatterChart`, `Sparkline`만 쓴다.
- `Heatmap`은 데이터에 없는 칸을 비워 둔다(0으로 칠하지 않는다). 서버 렌더링으로 확인했다.
- 화면의 값은 단위가 다르다. 가격과 최저가 AZ는 AZ별 값이고, 중단 빈도와 유지 추정과 placement score는 리전 전체 값이다. 화면 설명에 이 차이가 없어 사용자가 같은 AZ의 값으로 읽었다.
- 첫 모델 수집(2026-12-21T00:27Z)에서 `hf.ts`의 두 건을 찾았다. 같은 이름의 단일 GGUF 파일과 분할 파일을 함께 둔 저장소는 크기를 반환하지 않거나, 파일 목록의 순서에 따라 두 배로 집계한다. 분할 safetensors의 일부가 목록에 없어도 있는 파일만 합산한다.
- 타입 화면은 90일 가격 이력을 이미 읽는다(`TypeView`의 `history`). 캔들은 같은 응답에서 계산한다.

**이 계획이 정한 것.** 사용자 확인이 필요한 항목이다.

1. 추가하는 차트는 네 개다. 가격 이력의 캔들 보기(타입 화면), GPU 모델과 리전별 확보 점수(현황 화면), 리전별 Spot과 On-Demand(타입 화면), 양자화별 필요 메모리(GPU와 모델 화면).
2. 캔들의 하루는 브라우저 시간대의 날짜다. 오른 날은 `--up`, 내린 날은 `--down` 색이다(기존 등락 표시와 같다).
3. 확보 점수 Heatmap은 GPU 보기의 전체 리전 화면에만 둔다. 일반 계열은 93개여서 한 화면에 들어가지 않는다.
4. 현황 화면의 시장 요약 막대(CSS로 만든 `MarketPulse`, `GroupBars`)는 ztd-charts로 바꾸지 않는다. 36px 행에 맞춘 지금 표시가 동작하고, 바꿔도 보이는 정보가 늘지 않는다.
5. 분할 safetensors의 일부가 없는 저장소는 그 버전을 목록에서 제외한다(제외 목록에 표시). 크기를 낮게 추정해 판정이 "가능"으로 바뀌는 것보다 표시하지 않는 쪽을 선택했다.

**범위 밖.** 예측 차트(계획 3), 챗봇(계획 4), 시간대와 요일별 점수 Heatmap(계획 3), AZ별 placement score 수집, 가격 축의 로그 눈금(ztd-charts 0.14.0의 `ScatterChart`에 `xScale`이 없다).

**다른 계획과 함께 고치는 파일.** `packages/shared/src/i18n/{ko,en}.ts`, `packages/web/src/views/type/TypeView.tsx`, `packages/web/src/views/status/StatusView.tsx`, `packages/web/src/views/gpu/GpuView.tsx`, `packages/web/e2e/a11y.spec.ts`, `scripts/verify-lib.mjs`, `scripts/verify-live.mjs`. 새 문구 키는 `chart.`으로 시작한다. 이 계획을 먼저 실행하고 계획 3과 4는 그 결과 위에서 합친다.

## Global Constraints

- 계획 1, 1b, 1c, 1d, 2의 Global Constraints가 그대로 적용된다(리전 코드는 `regions.json`에서만, 클러스터는 네임스페이스 `spot-monitor` 안에서 추가만, 모든 kubectl 명령에 `--context icn-eks-01`, 식별자는 저장소에 넣지 않는다, 차트는 ztd-charts만, 알약 배지와 측면 강조 막대와 그라데이션과 이모지 없음, 값 없음은 `-`와 사유).
- 승인 범위는 `scripts/deploy.sh image`, `scripts/deploy.sh manifests`, CronJob `spot-monitor-models`의 실행 Job 하나의 생성과 삭제다. `deploy.sh core|edge`, 새 AWS 리소스, 비용 상한 변경은 하지 않는다.
- 커밋하지 않는다(사용자가 요청할 때만). ledger는 `.superpowers/sdd/2026-12-21-spot-monitor-plan-2b-charts/progress.md`에 직접 쓴다.
- 모든 변경은 실패하는 테스트를 먼저 쓰고 실패를 확인한 뒤 구현한다. 각 Task는 `npm run check` 종료 코드 0으로 끝낸다. Task 4부터는 `npm run e2e`도 통과해야 한다.
- 차트 규칙: 화면마다 주 차트는 지금 것 그대로다(타입 화면의 가격 이력, GPU 화면의 가격과 GPU 메모리). 새 차트는 높이 240px 이하다. 모든 차트는 `animate={false}`, `ariaLabel`, `data-chart` 선택자를 갖는다. 색은 `chartTheme`와 `directionColors`의 값만 쓴다. 표시하지 못한 항목은 차트 아래에 수와 이유를 문장으로 적는다. 숫자를 만들어 채우지 않는다.
- 문구는 `packages/shared/src/i18n/{ko,en}.ts`에 같은 키로 넣는다. 영어는 같은 뜻으로 쓴다. 필요 메모리에는 "추정"을 붙인다.
- 화면 테스트는 기존 테스트처럼 `ztd-charts`를 stub으로 바꾸고 stub이 받은 props(`data`, `ariaLabel`, `highlight`, `annotations`, `onClick`)로 단언한다. 실제 차트의 표시는 e2e와 Task 9의 눈 확인이 맡는다.
- 숫자: 캔들 차트 높이 240, 이동 평균은 기간 30일에 `[7]`, 90일에 `[7, 30]`, 그보다 짧으면 없음. Heatmap의 `colorCenter`는 5(6 이상은 강조색, 5 이하는 회색 계열). 양자화 차트 높이 200이고 버전이 2개 이상일 때만 표시, 가로선은 4개까지. Dumbbell 높이 160이고 두 가격이 다 있는 리전이 2곳 이상일 때만 표시.

## Review Focus

1. 짧거나 끊긴 가격 이력(점 1개, 기간이 시작한 뒤에 첫 점, 하루 동안 변경 없음): 캔들에 `NaN`이나 0이 없다. 변경이 없는 날은 시가, 고가, 저가, 종가가 같은 캔들이다. 캔들이 2개 미만이면 차트 대신 사유 문구를 표시한다. (Task 3, 4)
2. 점수가 없는 칸(리전이 제공하지 않음, 수집 전, 제한 오류 뒤 대기): Heatmap에 0이나 가장 옅은 칸으로 표시하지 않고 비운다. 모든 칸이 비면 패널은 사유 문구만 표시한다. (Task 3, 5)
3. 한 리전의 스냅샷이 없거나 On-Demand 가격이 없는 타입: Dumbbell은 두 가격이 다 있는 리전만 표시하고 빠진 리전 수를 문장으로 적는다. (Task 3, 6)
4. 버전이 하나뿐인 모델, 직접 입력, 화면의 리전이 GPU 타입을 제공하지 않는 경우: 양자화 차트를 표시하지 않거나 가로선 없이 표시하고 화면이 멈추지 않는다. (Task 3, 7)
5. Hugging Face 파일 목록의 순서가 바뀌어도 크기가 같다. 단일 파일과 분할 파일이 함께 있어도 두 배가 되지 않는다. 분할 safetensors의 일부가 없으면 크기를 반환하지 않는다. (Task 1)

---

### Task 1: `hf.ts`의 크기 집계 두 건

**Files:** Modify `packages/collector/src/hf.ts`, `hf.test.ts`, `jobs/models.test.ts`.

**Interfaces:** `ggufBytes(files: HfFile[], quant: string): number | null`, `safetensorsBytes(files: HfFile[]): number | null`. 시그니처는 그대로다.

- [ ] 테스트 `ggufBytes`: `x-q4_k_m.gguf`(9,000,000,000)와 `x-q4_k_m-00001-of-00002.gguf`(5,000,000,000), `x-q4_k_m-00002-of-00002.gguf`(4,000,000,000)가 함께 있으면 9,000,000,000이다. 파일 순서를 뒤집어도 같다. 분할 파일이 1개만 있고 단일 파일이 있으면 단일 파일 크기다. 분할 파일 1개만 있으면 null이다.
- [ ] 테스트 `safetensorsBytes`: `model-00001-of-00003.safetensors` 형식의 파일이 3개 중 2개이면 null이다. 3개와 `model_extra_tensors.safetensors`가 있으면 네 파일의 합이다. 분할이 아닌 파일만 있으면 지금과 같다.
- [ ] 테스트 `jobs/models.test.ts`: 분할 파일이 빠진 양자화 저장소는 `skipped`에 `no-weights`로 있고 그 모델의 다른 버전은 남는다.
- [ ] RED 확인 후 구현. `ggufBytes`는 같은 이름의 단일 파일과 분할 세트를 별도 후보로 두고 완전한 후보 가운데 가장 큰 값을 반환한다. `safetensorsBytes`는 `-NNNNN-of-NNNNN` 이름을 세트로 묶고 세트의 파일 수가 전체 수와 다르면 null을 반환한다.
- [ ] `npx vitest run packages/collector` 통과.

### Task 2: 값의 단위 표기

**Files:** Modify `packages/shared/src/i18n/ko.ts`, `en.ts`, `i18n.test.ts`.

- [ ] 테스트: `note.interruption`, `find.note.survival`, `find.note.az`의 한국어에 "리전 전체", 영어에 "whole region"이 있다.
- [ ] 문구를 고친다.
  - `note.interruption`: `Spot Advisor의 중단 빈도 구간. 리전 전체 기준이고 AZ별 값이 아닙니다` / `Spot Advisor interruption frequency range. It is for the whole region, not for one AZ`
  - `find.note.survival`: 지금 문장 앞에 `리전 전체 기준의 추정값이고 최저가 AZ의 값이 아닙니다. ` / `An estimate for the whole region, not for the cheapest AZ. `를 추가한다.
  - `find.note.az`: 지금 문장 뒤에 `. 유지 추정과 중단 빈도와 점수는 이 AZ가 아니라 리전 전체의 값입니다` / `. The survival estimate, the interruption range and the score are for the whole region, not for this AZ`를 추가한다.
- [ ] `npm run check` 통과.

### Task 3: 차트 데이터 함수

**Files:** Create `packages/web/src/views/status/detail/candles.ts`, `candles.test.ts`, `packages/web/src/views/status/market/scoreGrid.ts`, `scoreGrid.test.ts`, `packages/web/src/views/type/regionGaps.ts`, `regionGaps.test.ts`, `packages/web/src/views/gpu/needBars.ts`, `needBars.test.ts`.

**Interfaces (Produces):**
- `Candle { t: number; open: number; high: number; low: number; close: number }` (`t`는 그날 시작의 epoch ms)
- `dailyCandles(points: readonly SeriesPoint[], range: { from: number; to: number; offsetSec: number }): Candle[]` (`points`는 변경 시점의 `[epoch 초, 값]`, `offsetSec`는 UTC와의 차이. 시가는 그날 시작에 적용 중이던 값이고 그런 값이 없으면 그날의 첫 값, 종가는 그날 끝 또는 `to`에 적용 중이던 값, 고가와 저가는 그날 적용된 값의 최대와 최소. 첫 점보다 앞선 날은 만들지 않는다)
- `ScoreCell { gpu: string; region: string; score: number; types: string[] }` (`region`은 대문자 짧은 코드)
- `scoreGrid(snapshots: Record<string, RegionSnapshot | undefined>, catalog: InstanceCatalog, codes: string[]): ScoreCell[]` (GPU 타입을 `spec.gpu.name`으로 묶고, 리전마다 수집된 점수(`finite`이고 `scoreGap`이 없는 값) 가운데 가장 높은 값. 점수가 없는 조합은 만들지 않는다. 순서는 GPU 모델의 최고 점수 내림차순, 같으면 이름순)
- `regionGaps(type: string, snapshots: Record<string, RegionSnapshot | undefined>): { rows: Array<{ region: string; spot: number; od: number }>; left: number }` (`REGIONS` 순서. `left`는 Spot 최저가나 On-Demand 가격이 없어 빠진 리전 수이고 타입을 제공하지 않는 리전은 세지 않는다)
- `needBars(versions: ReadonlyArray<{ id: string; label: string; need: Need }>): Array<{ id: string; label: string; gib: number }>`
- `gpuMemoryMarks(catalog: InstanceCatalog, codes: string[], bars: ReadonlyArray<{ gib: number }>): number[]` (`codes`의 리전이 제공하는 GPU 타입의 GPU 1개 메모리(GiB)의 서로 다른 값 가운데 가장 작은 막대의 절반 이상이고 가장 큰 막대의 1.5배 이하인 값. 4개를 넘으면 그 메모리를 가진 타입이 많은 순서로 4개. 오름차순)

- [ ] 테스트 `dailyCandles`: 하루에 변경 3번이면 시가는 전날의 마지막 값이고 고가와 저가는 그날 값의 최대와 최소다. 변경이 없는 날은 네 값이 같다. 점 1개와 빈 배열은 `NaN` 없이 캔들 1개와 0개다. `offsetSec` 32,400이면 날짜 경계가 UTC 15시다. 마지막 캔들의 종가는 `to` 시점의 값이다.
- [ ] 테스트 `scoreGrid`: 같은 GPU 모델의 타입 두 개 가운데 높은 점수가 칸의 값이다. 점수가 없는 리전의 칸은 없다. 대기 중인 요청(`scoreGap`이 있는 요약)은 칸을 만들지 않는다. 스냅샷이 없는 리전은 건너뛴다.
- [ ] 테스트 `regionGaps`: On-Demand 가격이 없는 리전은 `rows`에 없고 `left`에 센다. 제공하지 않는 리전은 세지 않는다.
- [ ] 테스트 `needBars`, `gpuMemoryMarks`: 막대 순서는 입력 순서다. 범위 밖의 메모리 값은 없다. 5개 이상이면 4개다. GPU 타입이 없으면 빈 배열이다.
- [ ] RED 확인 후 구현, `npx vitest run packages/web/src/views` 통과.

### Task 4: 가격 이력의 캔들 보기

**Files:** Create `packages/web/src/views/status/detail/CandleChart.tsx`. Modify `PriceHistory.tsx`, `packages/web/src/views/type/TypeView.tsx`, `TypeView.test.tsx`, `detail.module.css`, i18n.

**Interfaces (Consumes):** `dailyCandles`, `seriesPath`, `useResource`, `directionColors`, `azSuffix`, `Segmented`.

- `TypeView`의 기간 선택 옆에 `Segmented` "보기"(`chart.view`: 선 `chart.view.line`, 캔들 `chart.view.candle`)를 둔다. 기본값은 선이고 화면 안의 상태다(주소에 넣지 않는다).
- `PriceHistory`에 `view: 'line' | 'candle'`을 추가한다. 캔들이면 `CandleChart`를 표시한다. 선 차트의 구간 선택 표는 선 보기에만 있다.
- `CandleChart`: 같은 `/api/series` 응답에서 "강조할 AZ"의 시계열로 `dailyCandles`를 계산해 `CandlestickChart`로 표시한다(`upColor`와 `downColor`는 `directionColors`의 `up`과 `down`, `format`은 `formatUsd`, `ma`는 Global Constraints의 값, `height={240}`). 아래에 `chart.candle.note`("{az}의 하루 단위 가격입니다. 날짜는 이 브라우저의 시간대 기준이고 마지막 캔들은 수집 시각까지입니다")를 둔다. 캔들이 2개 미만이면 `chart.candle.few`("캔들을 표시할 이력이 이틀 미만입니다")만 표시한다.
- 선택자: `[data-chart="candle"]`, `input[name$="-view"]`.

- [ ] 테스트: 보기를 캔들로 바꾸면 `[data-chart="candle"]`이 있고 `[data-chart="price"]`가 없다. 강조할 AZ를 바꾸면 안내 문구의 AZ가 바뀐다. 이력이 하루뿐이면 사유 문구가 표시된다. 영어 화면에 한글이 없다.
- [ ] RED 확인 후 구현. 날짜 축이 표시되는지 화면에서 확인한다(`x`에 ms 값을 쓰고, 날짜로 표시되지 않으면 `Date`로 바꾼다). `npm run check`, `npm run e2e` 통과.

### Task 5: GPU 모델과 리전별 확보 점수

**Files:** Create `packages/web/src/views/status/market/ScoreGrid.tsx`. Modify `packages/web/src/views/status/StatusView.tsx`, `StatusView.test.tsx`, `market.module.css`, i18n.

**Interfaces (Consumes):** `scoreGrid`, `gpuTypeNames`, `Panel`, `REGIONS`.

- `StatusView`에서 전체 리전(`single === undefined`)이고 `filters.mode === 'gpu'`일 때 `RegionCompare` 아래에 패널 `chart.scores.title`("GPU 모델별 확보 점수")을 표시한다.
- `ScoreGrid`: `Heatmap`(`x` 리전, `y` GPU 모델, `value` 점수, `showValues`, `colorCenter={5}`, `legendLabels`는 `chart.scores.low`와 `chart.scores.high`). 높이는 GPU 모델 수 x 28 + 축이고 240을 넘으면 최고 점수가 높은 8개만 표시하고 나머지 수를 문장으로 적는다. 도움말(`tooltip`)에는 그 GPU 모델의 타입(`gpuTypeNames`)과 점수를 표시한다.
- 아래 안내 `chart.scores.note`: "칸의 값은 그 GPU 모델을 가진 타입들의 placement score 가운데 가장 높은 값입니다(리전 전체에 1대를 요청한 점수). 빈 칸은 그 리전이 제공하지 않거나 점수를 아직 수집하지 못한 경우입니다". 칸이 하나도 없으면 `chart.scores.none`("표시할 점수가 없습니다")만 표시한다.
- 선택자: `[data-panel="scores"]`, `[data-chart="scores"]`.

- [ ] 테스트: GPU 보기의 전체 리전에서 패널이 있고 일반 보기와 단일 리전에서는 없다. 점수가 하나도 없으면 사유 문구다. 9개 이상이면 8개와 나머지 수 문장이 있다.
- [ ] RED 확인 후 구현, `npm run check`, `npm run e2e` 통과.

### Task 6: 리전별 Spot과 On-Demand

**Files:** Create `packages/web/src/views/type/RegionGaps.tsx`. Modify `TypeView.tsx`, `TypeView.test.tsx`, `TypeView.module.css`, i18n.

- `TypeView`의 옆 컬럼에서 `RegionQuotes` 아래에 패널 `chart.gap.title`("리전별 Spot과 On-Demand")을 둔다. `regionGaps`의 `rows`가 2개 이상일 때만 표시한다.
- `RegionGaps`: `DumbbellChart`(`label` 리전, `start` Spot 최저가, `end` On-Demand, `labels`는 `chart.gap.spot`("Spot 최저가")과 `chart.gap.od`("On-Demand"), `sort={false}`, `zero`, `format`은 `formatUsd`, `height={160}`). `left`가 1 이상이면 `chart.gap.left`("가격이 없는 리전 {n}곳은 표시하지 않았습니다")를 표시한다.
- 선택자: `[data-panel="type-gaps"]`, `[data-chart="gap"]`.

- [ ] 테스트: 리전 2곳 이상에 두 가격이 있으면 패널이 있고 1곳이면 없다. On-Demand 가격이 없는 리전이 있으면 문장에 그 수가 있다.
- [ ] RED 확인 후 구현, `npm run check`, `npm run e2e` 통과.

### Task 7: 양자화별 필요 메모리

**Files:** Create `packages/web/src/views/gpu/NeedBars.tsx`. Modify `GpuView.tsx`, `GpuView.test.tsx`, `GpuView.module.css`, i18n.

**Interfaces (Consumes):** `needBars`, `gpuMemoryMarks`, `GpuView`의 `versions`, `gpuToQuery`.

- `GpuView`에서 `NeedLine` 아래에 패널 `chart.needs.title`("양자화별 필요 메모리(추정)")을 둔다. `versions`가 2개 이상일 때만 표시한다.
- `NeedBars`: 세로 `BarChart`(`x` 버전 이름, `y` GiB, `highlight`는 선택한 버전, `annotations`는 `gpuMemoryMarks`의 값마다 `{ type: 'line', y, label }`이고 레이블은 `chart.needs.mark`("GPU 1개 {n} GiB"), `height={200}`). 막대를 누르면 그 버전을 선택한다(`ModelForm`의 양자화 선택과 같은 주소 변경).
- 아래 안내 `chart.needs.note`: "가로선은 GPU 한 개의 메모리입니다. 판정은 필요 메모리가 GPU 메모리의 90% 이하일 때 가능이므로 선 바로 아래의 막대는 여유 적음입니다".
- 선택자: `[data-panel="needs"]`, `[data-chart="needs"]`.

- [ ] 테스트: 버전이 2개 이상인 모델에서 패널이 있고 직접 입력과 버전 1개인 모델에서는 없다. 컨텍스트를 바꾸면 stub이 받은 막대 값이 바뀐다. stub의 `onClick`을 한 버전의 행으로 호출하면 주소의 `q`가 그 버전의 id가 된다. `highlight`는 선택한 버전이다. 영어 화면에 한글이 없다.
- [ ] RED 확인 후 구현, `npm run check`, `npm run e2e` 통과.

### Task 8: 개발 데이터, e2e, 배포 후 검증

**Files:** Modify `scripts/make-dev-data.mjs`(필요할 때만), `fixtures/dev-data/**`, `packages/web/e2e/{status,gpu,a11y}.spec.ts`(타입 화면의 e2e는 `status.spec.ts`에 있다), `scripts/verify-lib.mjs`, `verify-lib.test.mjs`, `verify-live.mjs`.

- [ ] 개발 데이터에 GPU 모델 2개 이상이 리전 2곳 이상에서 점수를 갖고, 버전이 2개 이상인 모델이 있는지 확인한다. 없으면 `make-dev-data.mjs`를 고친다.
- [ ] e2e: 타입 화면에서 캔들 보기로 바꾸면 캔들 차트가 표시되고 선 보기로 돌아온다. 리전별 Spot과 On-Demand 패널이 표시된다. `/?region=all&mode=gpu`에 확보 점수 패널이 표시된다. `/gpu`에서 막대를 누르면 양자화가 바뀐다. 360x800에서 가로로 넘치지 않는다. `a11y.spec.ts`에 캔들 보기와 `/?region=all&mode=gpu`를 추가한다.
- [ ] `verify-live`: 브라우저에서 `/?region=all&mode=gpu`의 확보 점수 차트에 값이 있는 칸이 1개 이상이다(검사 21개).
- [ ] `npm run check`, `npm run e2e` 통과.

### Task 9: 리뷰, 수정, 배포, 확인

- [ ] 새 리뷰어 한 명의 전체 리뷰와 수정 한 번.
- [ ] 배포 전 노드 배치 확인, 백필 Job 없음 확인, `scripts/deploy.sh image`, `scripts/deploy.sh manifests --dry-run`, `scripts/deploy.sh manifests`, 배포 후 노드 배치 확인.
- [ ] 모델 수집 한 번: `kubectl --context icn-eks-01 -n spot-monitor create job spot-monitor-models-2b --from=cronjob/spot-monitor-models`, 완료를 기다려 로그의 모델 수와 제외한 저장소를 ledger에 적고 그 Job을 삭제한다. 카탈로그에서 Qwen2.5 Coder 14B Instruct에 GGUF 버전이 있는지, 분할 파일이 빠진 저장소가 제외 목록에 있는지 확인한다.
- [ ] `node scripts/verify-live.mjs` 통과. 실패하면 이미지 `ee8688755e18`과 이전 매니페스트로 되돌린다.
- [ ] 화면 네 곳을 라이트와 다크, 한국어와 영어로 열어 레이블 겹침과 넘침이 없는지 눈으로 확인한다.
