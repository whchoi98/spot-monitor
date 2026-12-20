# Spot Monitor 계획 1b: 주식 대시보드 UI 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 현황 화면을 주식 대시보드 구성(지수 띠, 시장 요약, 등락 표, 타입 화면)으로 바꾸고, 그 구성에 필요한 24시간과 7일 가격 변동을 수집기가 스냅샷에 넣는다.

**Architecture:** 가격 수집 작업이 `prices/<region>` 레이어에 최근 7일의 가격 변화(`window`)를 보관하고 `buildSnapshot`이 AZ별 `spot1d`, `spot7d`와 타입별 `trend`를 계산한다. 웹은 스냅샷만으로 변동률, Spot 지수, 상승과 하락 분포, 변동 상위를 계산한다(API 변경 없음). 화면은 고정 상단 블록(커맨드 바와 지수 띠), 패널 그리드, 하단 상태 바로 구성하고 `?open=<타입>`이면 현황 대신 타입 화면을 표시한다.

**Tech Stack:** 기존과 같다(TypeScript 7, Vitest 5, React 19, ztd-charts 0.14.0, `@tanstack/react-virtual` 3, CSS Modules, Playwright, axe). 새 개발 의존성은 글꼴 원본인 `@fontsource/pretendard`와 `@fontsource/jetbrains-mono`뿐이다.

**Spec:** `docs/superpowers/specs/2026-12-19-spot-monitor-stock-dashboard-ui-design.md` (기준 설계: `docs/superpowers/specs/2026-12-19-spot-monitor-design.md`)

## Global Constraints

- 계획 1의 Global Constraints가 그대로 적용된다: 리전 코드는 `packages/shared/src/config/regions.json`에서만 읽는다. 클러스터 `icn-eks-01`은 네임스페이스 `spot-monitor` 안에서 추가만 하고 모든 kubectl 명령에 `--context icn-eks-01`을 붙인다. 계정 ID, ARN, CloudFront 주소, 비밀번호는 추적 파일, ledger, 메모리에 쓰지 않는다. 도구 출력은 `sed`로 가린 뒤 읽는다.
- 이 디렉터리는 git 저장소가 아니다. 커밋 단계가 없고 ledger는 `.superpowers/sdd/2026-12-19-spot-monitor-plan-1b-stock-dashboard-ui/progress.md`에 직접 쓴다.
- 모든 변경은 실패하는 테스트를 먼저 쓰고 실패를 확인한 뒤 구현한다. 각 Task는 `npm run check` 종료 코드 0으로 끝낸다. 화면을 바꾼 Task 6부터는 `npm run e2e`도 통과해야 한다(Task 6~10 사이에는 그 Task가 바꾼 기대값을 같은 Task에서 고친다).
- 차트는 ztd-charts만 쓴다. 알약 배지, 박스 한쪽의 강조 막대, 그라데이션, 글로우, 자간을 벌린 대문자 영문 소제목, 반복 모션을 쓰지 않는다. 이모지를 쓰지 않는다.
- 색: 상승 `--up`(빨강), 하락 `--down`(파랑), 보합은 본문색. 방향은 부호와 삼각형 SVG로도 표시한다. 음수 부호는 U+2212, 값 없음은 `-`다.
- 문구는 `packages/shared/src/i18n/{ko,en}.ts`에 같은 키로 넣는다. 한국어는 "계열", "컬럼", "오레곤"을 쓴다. 짧은 문구 끝에 마침표를 찍지 않는다.
- 값이 없으면 `null`이고 화면에는 `-`와 사유(`title` 또는 안내 문장)를 표시한다. 0%와 값 없음을 구분한다.
- 유지하는 값: `--row-h: 36px`, `--content-max: 1760px`, 4px 간격 격자, 줄 높이 4px 배수.
- 유지하는 선택자: `tr[data-type]`, `tr[data-az]`, `[data-chart="price"]`, `[data-chart="score"]`, `td[data-col]`, `th[data-head]`, `button[data-sort]`, `input[name="mode"]`, `tr[data-job][data-region]`.
- 참조 프로젝트 `~/my-project/apps/stock-monitoring`은 읽기만 하고 `.env`는 읽지 않는다.

## Review Focus

1. 이전 형식 스냅샷(`spot1d`, `spot7d`, `trend` 없음: 서비스 워커 캐시, 배포 직후): 변동은 `-`로 표시되고 0%나 보합으로 집계되지 않으며 요약 패널은 사유를 표시한다. (Task 1, 4, 8, 9)
2. 한 타입의 AZ 구성이 기간 안에 바뀐 경우(AZ가 새로 생기거나 과거 가격이 없는 AZ): 그 AZ의 변동은 `-`이고 리전 변동은 과거 가격이 있는 AZ의 최저가로 계산한다. (Task 1, 2)
3. 한 리전의 가격 수집이 멈춘 경우: 변동의 기준 시각은 `pricesAt`이고 지수 띠와 상태 바가 지연을 문구로 표시한다. 타입이 없거나 On-Demand 가격이 없으면 지수는 0이 아니라 `-`다. (Task 4, 6)
4. `localStorage`를 쓸 수 없거나 값이 손상된 경우(사생활 보호 모드, 용량 초과, 다른 형식): 관심 목록은 빈 목록으로 동작하고 같은 세션에서는 추가와 삭제가 된다. (Task 5)
5. 선택한 리전이 제공하지 않는 타입을 연 경우(`?open=<타입>&region=<short>`): 안내 문장과 그 타입을 제공하는 리전의 표를 표시하고 차트 요청을 보내지 않는다. (Task 10)

---

### Task 1: shared, 변동 계산과 분류

**Files:**
- Modify: `packages/shared/src/types.ts`, `packages/shared/src/status.ts`, `packages/shared/src/index.ts`
- Create: `packages/shared/src/change.ts`, `packages/shared/src/typeClass.ts`
- Test: `packages/shared/src/change.test.ts`, `packages/shared/src/typeClass.test.ts`, `packages/shared/src/status.test.ts`

**Interfaces:**
- Produces:
  - `AzStatus.spot1d?: number | null`, `AzStatus.spot7d?: number | null`, `TypeStatus.trend?: Array<number | null>` (선택 필드: 이전 형식 스냅샷에는 없다)
  - `DAY_SEC = 86400`, `WEEK_SEC = 604800`, `TREND_STEP_SEC = 21600`, `TREND_POINTS = 29`
  - `valueAt(points: readonly SeriesPoint[], t: number): number | null` (오름차순 목록에서 시각이 `t` 이하인 마지막 값)
  - `changePct(now: number | null | undefined, prev: number | null | undefined): number | null` (소수 둘째 자리, `-0`은 `0`)
  - `trendTimes(end: number): number[]` (오름차순 29개, 마지막이 `end`)
  - `TYPE_CLASSES = ['general','compute','memory','storage','accelerated','hpc','other'] as const`, `type TypeClass`, `typeClass(family: string): TypeClass`
  - `RegionSummary`에 `minSpot1d`, `minSpot7d`, `change1dPct`, `change7dPct` (모두 `number | null`), `trend: Array<number | null>`

- [ ] **Step 1: 실패하는 테스트 작성**

```ts
// change.test.ts
expect(valueAt([[10, 1], [20, 2]], 9)).toBeNull();
expect(valueAt([[10, 1], [20, 2]], 10)).toBe(1);
expect(valueAt([[10, 1], [20, 2]], 19)).toBe(1);
expect(valueAt([[10, 1], [20, 2]], 25)).toBe(2);
expect(valueAt([], 5)).toBeNull();
expect(changePct(1.05, 1)).toBe(5);
expect(changePct(0.0312, 0.0308)).toBe(1.3);
expect(Object.is(changePct(0.99999999, 1), 0)).toBe(true);
for (const [a, b] of [[1, null], [null, 1], [1, undefined], [1, 0], [1, -2], [NaN, 1], [1, Infinity]]) expect(changePct(a, b)).toBeNull();
expect(trendTimes(1_000_000)).toHaveLength(29);
expect(trendTimes(1_000_000).at(-1)).toBe(1_000_000);
expect(trendTimes(1_000_000)[0]).toBe(1_000_000 - 28 * 21600);
// typeClass.test.ts
const cases = { m7g: 'general', t4g: 'general', a1: 'general', mac2: 'general', c6g: 'compute', r7g: 'memory', x2idn: 'memory', z1d: 'memory',
  'u-6tb1': 'memory', 'u7i-12tb': 'memory', i4i: 'storage', im4gn: 'storage', is4gen: 'storage', d3en: 'storage', h1: 'storage',
  g6e: 'accelerated', p5: 'accelerated', inf2: 'accelerated', trn1: 'accelerated', dl1: 'accelerated', vt1: 'accelerated', f2: 'accelerated',
  hpc7g: 'hpc', zz9: 'other', '': 'other' };
// status.test.ts (Review Focus 1, 2)
// azs: [{spot 0.03, spot1d 0.02, spot7d 0.04}, {spot 0.05, spot1d 0.01, spot7d null}], trend [null, 0.04, 0.03]
//   -> minSpot1d 0.01, minSpot7d 0.04, change1dPct 200, change7dPct -25, trend 그대로
// 필드가 없는 TypeStatus -> minSpot1d, minSpot7d, change1dPct, change7dPct 모두 null, trend []
```

- [ ] **Step 2: 실패 확인.** Run: `npx vitest run packages/shared/src/change.test.ts packages/shared/src/typeClass.test.ts packages/shared/src/status.test.ts`. Expected: FAIL (모듈 없음, 필드 없음)
- [ ] **Step 3: 구현.** `typeClass`는 계열 이름에서 첫 숫자나 `-` 앞의 영문자를 접두어로 삼아 표로 찾는다.
- [ ] **Step 4: 통과 확인.** Run: 같은 명령. Expected: PASS
- [ ] **Step 5: 전체 확인.** Run: `npm run check`. Expected: 종료 코드 0

### Task 2: collector, 가격 window와 스냅샷 필드

**Files:**
- Modify: `packages/collector/src/layers.ts`, `packages/collector/src/jobs/prices.ts`, `packages/collector/src/snapshot.ts`, 필요하면 `scripts/make-dev-data.mjs`
- Create: `packages/collector/src/window.ts`
- Test: `packages/collector/src/window.test.ts`, `packages/collector/src/jobs/prices.test.ts`, `packages/collector/src/snapshot.test.ts`

**Interfaces:**
- Consumes: Task 1의 `valueAt`, `trendTimes`, `DAY_SEC`, `WEEK_SEC`; `SpotPriceRecord { type, az, ts, price }`
- Produces:
  - `type PriceWindow = Record<string, Record<string, SeriesPoint[]>>`, `PricesLayer.window?: PriceWindow`
  - `WINDOW_SEC = WEEK_SEC`, `mergeWindow(window: PriceWindow, records: SpotPriceRecord[], from: number): PriceWindow`
  - 스냅샷의 `AzStatus.spot1d`, `spot7d`, `TypeStatus.trend`

- [ ] **Step 1: 7일치 읽기 시간 측정(읽기 전용).** 가장 큰 리전에서 `aws ec2 describe-spot-price-history --region us-east-1 --product-descriptions Linux/UNIX --start-time <7일 1시간 전> --query 'length(SpotPriceHistory)'`를 `time`으로 실행한다. Expected: 기록 수와 걸린 시간. 300초를 넘으면 Task 12에서 첫 실행을 긴 제한 시간의 일회성 Job으로 실행하도록 ruling을 남긴다.
- [ ] **Step 2: 실패하는 테스트 작성**

```ts
// window.test.ts
const w = { 'm7g.large': { a: [[100, 1], [200, 2], [300, 3]] } };
const r = [{ type: 'm7g.large', az: 'a', ts: 400, price: 4 }, { type: 'm7g.large', az: 'b', ts: 150, price: 9 }];
expect(mergeWindow(w, r, 250)).toEqual({ 'm7g.large': { a: [[200, 2], [300, 3], [400, 4]], b: [[150, 9]] } });
// 같은 시각의 기록은 한 번만, 인자는 바뀌지 않음, 점이 없는 시리즈는 빠짐, 순서가 섞인 기록도 오름차순
// prices.test.ts
// 레이어 없음 또는 window 없음 -> startTime === now - 7 * 86400 - 3600
// window: {} 있고 updatedAt === now - 600 -> startTime === now - 3600
// 7일치를 읽어도 latest보다 오래된 기록은 appendPoints로 쓰지 않음(count는 새 점의 수)
// 기록한 레이어에 window가 있고 from === now - 7 * 86400 기준으로 잘림
// snapshot.test.ts (Review Focus 2)
// prices.updatedAt = T, window a: [[T-8d, 1], [T-2d, 2], [T-1h, 3]], b: [[T-2h, 5]]
//   -> a.spot1d 2, a.spot7d 1, b.spot1d null, b.spot7d null
//   -> trend 길이 29, trend[0] === 1, trend.at(-1) === 3
// window 없음 -> spot1d null, spot7d null, trend []
```

- [ ] **Step 3: 실패 확인.** Run: `npx vitest run packages/collector/src/window.test.ts packages/collector/src/jobs/prices.test.ts packages/collector/src/snapshot.test.ts`. Expected: FAIL
- [ ] **Step 4: 구현.** `runPrices`의 시작 시각은 `layer?.window == null`이면 `now - WINDOW_SEC - LOOKBACK_SEC`, 아니면 기존 식이다. 레이어는 `{ region, updatedAt: now, latest, window: mergeWindow(layer?.window ?? {}, records, now - WINDOW_SEC) }`로 쓴다. 1시간 조회를 가정한 기존 테스트의 레이어에는 `window: {}`를 추가한다. `jobs/backfill.ts`는 바꾸지 않는다(백필 뒤 첫 가격 수집이 window를 다시 채운다).
- [ ] **Step 5: 통과 확인.** Run: 같은 명령. Expected: PASS
- [ ] **Step 6: 개발 데이터 확인.** Run: `npm run dev-data` 뒤 스냅샷 하나에서 `spot1d`가 숫자인 AZ 수와 `trend` 길이를 출력한다. Expected: `trend` 길이 29, `spot1d`와 `spot7d`가 숫자인 AZ가 1개 이상, 24시간 변동이 양수, 음수, 0인 타입이 각각 1개 이상. 없으면 `make-dev-data.mjs`의 가격 생성 구간을 고친다.
- [ ] **Step 7: 전체 확인.** Run: `npm run check`. Expected: 종료 코드 0

### Task 3: 토큰, 글꼴, 다크 기본 테마

**Files:**
- Modify: `packages/web/src/styles/tokens.css`, `tokens.test.ts`, `base.css`, `packages/web/index.html`, `packages/web/public/boot.js`, `packages/web/src/app/prefs.ts`, `prefs.test.ts`, `app/chartTheme.ts`, `chartTheme.test.ts`, `pwa/swConfig.ts`, `swConfig.test.ts`, `scripts/build-fonts.sh`, `packages/web/package.json`, CSS Modules의 `font-weight: 700`
- Create: `packages/web/src/assets/fonts/`의 Pretendard와 JetBrains Mono 파일, 두 OFL 라이선스 파일
- Delete: NanumSquare와 D2Coding 글꼴 파일과 그 라이선스 파일

**Interfaces:**
- Produces: 토큰 `--up`, `--down`, `--up-weak`, `--down-weak`(두 테마), 글꼴 굵기 400과 600, `ThemePref` 기본값 `'dark'`

토큰 시작값(참조 프로젝트). 대비 검사를 통과하지 못하는 값은 같은 색상에서 명도만 조정하고 최종값을 ledger에 적는다.

| 토큰 | 다크 | 라이트 |
|---|---|---|
| `--bg` | `#0B0E14` | `#EEF1F6` |
| `--surface` | `#11151D` | `#FFFFFF` |
| `--surface-2` | `#171C26` | `#F4F6FA` |
| `--border` | `#1E2533` | `#D9DEE7` |
| `--border-strong` | 표면 대비 3 이상이 되는 값 | 표면 대비 3 이상이 되는 값 |
| `--text` | `#F2F5FA` | `#111827` |
| `--text-muted` | `#A6AFC0` | `#4B5565` |
| `--accent` | `#F2A93B` | `#97600B` |
| `--up` | `#F5445A` | `#DE2B39`에서 조정 |
| `--down` | `#4391FF` | `#2067D0`에서 조정 |
| `--ok` | `#2FB37A` | `#1E8E5F`에서 조정 |

- [ ] **Step 1: 실패하는 테스트 작성.** `tokens.test.ts`: 두 테마에서 `--up`, `--down`이 `--bg`, `--surface`, `--surface-2`, `--accent-weak` 위에서 대비 4.5 이상, `--up`과 `--down`의 색상 차이(둘의 hue 차 90도 이상), "보라 계열 없음"은 `--down`을 제외한 강조색에 유지. `prefs.test.ts`: 저장값이 없으면 `'dark'`, `boot.js`도 같은 결과, 저장값 `system`은 시스템 설정. `swConfig.test.ts`: `theme_color`는 다크 `--surface`, `background_color`는 다크 `--bg`. `chartTheme.test.ts`: 기존 일치 검사에 `up`, `down` 추가.
- [ ] **Step 2: 실패 확인.** Run: `npx vitest run packages/web/src/styles packages/web/src/app/prefs.test.ts packages/web/src/app/chartTheme.test.ts packages/web/src/pwa`. Expected: FAIL
- [ ] **Step 3: 글꼴 빌드.** `npm i -D @fontsource/pretendard @fontsource/jetbrains-mono -w @spot-monitor/web` 뒤 `scripts/build-fonts.sh`를 인자 없이 `node_modules`에서 읽도록 바꾼다. Pretendard 400과 600은 기본 라틴, 기존 구두점 범위, KS X 1001 한글 2,350자, `ko.ts`에 쓰인 모든 문자의 합집합으로 자른다. JetBrains Mono 400과 600은 기존 고정폭 범위로 자른다. Expected: 본문 글꼴 파일 각각 400 KB 이하, 고정폭 파일 각각 20 KB 이하
- [ ] **Step 4: 구현.** 토큰 값, `@font-face`, `index.html`의 preload와 `theme-color`, `boot.js`, `prefs.ts`, `chartTheme.ts`, 매니페스트 색. CSS의 `font-weight: 700`은 `600`으로 바꾼다.
- [ ] **Step 5: 통과 확인.** Run: Step 2와 같은 명령. Expected: PASS
- [ ] **Step 6: 전체 확인.** Run: `npm run check && npm run e2e`. Expected: 둘 다 종료 코드 0 (기본 테마에 의존한 브라우저 테스트는 이 Task에서 고친다)

### Task 4: 시장 계산 모듈

**Files:**
- Create: `packages/web/src/views/status/market.ts`
- Test: `packages/web/src/views/status/market.test.ts`

**Interfaces:**
- Consumes: Task 1의 `summarize` 새 필드, `typeClass`, `isGpuType`
- Produces:
  - `type ChangePeriod = '1d' | '7d'`
  - `interface TypeQuote { spec: InstanceSpec; summary: RegionSummary; change: number | null }`
  - `quotesOf(snapshot: RegionSnapshot, catalog: InstanceCatalog, mode: 'general' | 'gpu', period: ChangePeriod): TypeQuote[]`
  - `interface SpotIndex { value: number | null; change: number | null; count: number }`, `spotIndex(snapshot, catalog, scope: 'all' | 'gpu'): SpotIndex`
  - `interface Breadth { up: number; flat: number; down: number; none: number; upShare: number | null }`, `breadth(quotes): Breadth`
  - `movers(quotes: TypeQuote[], dir: 'up' | 'down', n: number): TypeQuote[]`
  - `interface GroupChange { key: string; count: number; avg: number }`, `groupChanges(quotes, mode): GroupChange[]`

- [ ] **Step 1: 실패하는 테스트 작성.** 핵심 단정:
  - `spotIndex`: On-Demand 1, 최저가 0.2, 0.3, 0.6인 세 타입은 `value 30`(중앙값, 소수 첫째 자리). 24시간 전 최저가가 0.2, 0.2, 0.6이면 `change 10`. 24시간 전 값이 하나도 없으면 `change null`. On-Demand가 없는 타입만 있으면 `{ value: null, change: null, count: 0 }` (Review Focus 3).
  - `breadth`: 변동 `[1.2, 0, -0.5, null, null]`은 `{ up: 1, flat: 1, down: 1, none: 2, upShare: 33 }`, 전부 `null`이면 `upShare null` (Review Focus 1).
  - `movers(q, 'up', 2)`: 양수만 큰 순서, 같은 값은 타입 이름 순서. `'down'`은 음수만 작은 순서. 0과 `null`은 어느 쪽에도 없다.
  - `groupChanges(q, 'general')`: 키는 `typeClass`, `avg`는 변동이 있는 타입의 평균(소수 둘째 자리), 변동이 있는 타입이 없는 분류는 빠진다. 평균 내림차순. `'gpu'`의 키는 `spec.gpu?.name ?? 'other'`.
- [ ] **Step 2: 실패 확인.** Run: `npx vitest run packages/web/src/views/status/market.test.ts`. Expected: FAIL
- [ ] **Step 3: 구현.**
- [ ] **Step 4: 통과와 전체 확인.** Run: 같은 명령과 `npm run check`. Expected: PASS, 종료 코드 0

### Task 5: 공통 조각과 관심 목록

**Files:**
- Create: `packages/web/src/components/{Panel,Stat,ChangeText,RangeGauge,StarButton}.tsx`와 CSS Modules, `packages/web/src/app/watchlist.ts`
- Modify: `packages/web/src/components/icons.tsx` (TriangleUp, TriangleDown, Star, StarFilled, ArrowLeft), `packages/shared/src/i18n/{ko,en}.ts`
- Test: 각 컴포넌트의 `.test.tsx`, `packages/web/src/app/watchlist.test.ts`

**Interfaces:**
- Produces:
  - `<Panel title meta? actions? flush? data-panel?>`: `section[aria-labelledby]`, 제목은 `h2`
  - `<Stat label value hint? />`
  - `<ChangeText value={number | null} unit="%" | "pt" reason? />`: `span[data-dir="up" | "down" | "flat" | "none"]`, 표시 `+1.23%`, `−0.45%`, `0.00%`, `-`
  - `<RangeGauge label low high value format />`: `low`, `high`, `value` 중 하나가 없거나 `low === high`이면 `-`
  - `<StarButton type />`: `button[aria-pressed]`
  - `WATCH_KEY = 'sm.watch'`, `WATCH_MAX = 200`, `useWatchlist(): { types: string[]; has(type: string): boolean; toggle(type: string): void }`

- [ ] **Step 1: 실패하는 테스트 작성.** `ChangeText`: `1.234`는 `data-dir="up"`과 글자 `+1.23%`, `-0.45`는 `down`과 `−0.45%`(U+2212), `0`은 `flat`과 `0.00%`, `null`은 `none`과 `-`, 삼각형 SVG는 `aria-hidden`. `RangeGauge`: `low 1, high 3, value 2`는 표시 위치 50%, `low === high`와 `null`은 `-`, 범위 밖 값은 0%와 100%로 제한. `watchlist` (Review Focus 4): 저장값 `{"a":1}`, `not json`, 숫자가 섞인 배열은 빈 목록 또는 문자열만 남김. `setItem`이 예외를 던져도 `toggle` 뒤 `has`가 참. `getItem`이 예외를 던지면 빈 목록. 200개를 넘으면 가장 오래된 것부터 뺀다. 두 컴포넌트가 같은 목록을 본다.
- [ ] **Step 2: 실패 확인.** Run: `npx vitest run packages/web/src/components packages/web/src/app/watchlist.test.ts`. Expected: 새 테스트 FAIL
- [ ] **Step 3: 구현.**
- [ ] **Step 4: 통과와 전체 확인.** Run: 같은 명령과 `npm run check`. Expected: PASS, 종료 코드 0

### Task 6: 셸, 지수 띠와 하단 상태 바

**Files:**
- Create: `packages/web/src/components/{RegionStrip,StatusBar}.tsx`와 CSS Modules
- Modify: `packages/web/src/App.tsx`, `App.module.css`, `components/TopBar.tsx`와 CSS, i18n
- Test: `RegionStrip.test.tsx`, `StatusBar.test.tsx`, `App.test.tsx`, `TopBar.test.tsx`

**Interfaces:**
- Consumes: Task 4의 `spotIndex`, Task 5의 `ChangeText`, 기존 `useResource`, `snapshotPath`, `STALE_AFTER_SEC`, `Time`
- Produces: `nav[data-strip]` 안의 `a[data-region="<short>"]`(주소 `/?region=<short>`, 현재 `mode` 유지), `[data-index="all" | "gpu"]`, `footer[data-statusbar]`

- [ ] **Step 1: 실패하는 테스트 작성.** `RegionStrip`: 리전 4곳의 셀이 `regions.json` 순서로 있고 지수와 변동(pt)을 표시한다. 스냅샷을 아직 받지 못한 리전은 `-`다. `pricesAt`이 `STALE_AFTER_SEC`보다 오래된 리전은 "지연" 문구를 표시하고 지수는 그대로 표시한다(Review Focus 3). 이전 형식 스냅샷이면 지수는 있고 변동은 `-`다. `StatusBar`: 리전별 가격 수집 시각, 오프라인이면 오프라인 문구, 현재 시각. `App`: 상단 블록과 `main`과 상태 바가 이 순서로 있다.
- [ ] **Step 2: 실패 확인.** Run: `npx vitest run packages/web/src/components packages/web/src/App.test.tsx`. Expected: FAIL
- [ ] **Step 3: 구현.** 상단 블록은 `position: sticky`다. 상태 바는 900px 이상에서 화면 아래에 고정하고 그 미만에서는 본문 끝에 둔다. 지수 띠는 900px 미만에서 2개씩 두 줄로 놓는다.
- [ ] **Step 4: 통과와 전체 확인.** Run: `npm run check && npm run e2e`. Expected: 둘 다 종료 코드 0

### Task 7: 필터와 도구 줄

**Files:**
- Modify: `packages/web/src/views/status/filters.ts`, `filters.test.ts`, `rows.ts`, `rows.test.ts`, `FilterBar.tsx`와 테스트, i18n
- Create: `packages/web/src/views/status/ToolsRow.tsx`와 CSS, `ToolsRow.test.tsx`

**Interfaces:**
- Consumes: Task 4의 `ChangePeriod`
- Produces:
  - `Filters`: `regions`를 없애고 `region: string`(리전 short 또는 `'all'`), `chg: ChangePeriod`, `watch: boolean`을 추가
  - `REGION_COLUMNS = ['spot','change','savings','score','interruption'] as const`, `COMPARE_COLUMNS = ['spot','change','score'] as const`
  - 정렬 키 `<short>.change` (기간은 `filters.chg`), `sortRows(rows, sort, dir, period)`
  - 주소: `region=<short>|all`(기본값은 첫 리전이고 주소에서 생략), `chg=7d`(기본 `1d` 생략), `watch=1`
  - `<ToolsRow>`: `input[name="region"]`, `input[name="mode"]`, `input[name="chg"]`, `button[data-watch][aria-pressed]`

- [ ] **Step 1: 실패하는 테스트 작성.** `parseFilters({})`는 `region`이 첫 리전의 short, `chg '1d'`, `watch false`. `region=zzz`와 이전의 `regions=icn,nrt`는 첫 리전. `filtersToQuery`는 기본값을 생략하고 왕복해도 같다. `<short>.change` 정렬은 변동이 없는 행을 두 방향 모두 끝에 둔다. `ToolsRow`: 리전 4개와 "비교"가 있고 900px 미만에서는 "비교"가 없으며 주소가 `region=all`이어도 첫 리전을 선택한 것으로 표시한다.
- [ ] **Step 2: 실패 확인.** Run: `npx vitest run packages/web/src/views/status`. Expected: 새 테스트 FAIL
- [ ] **Step 3: 구현.** `FilterBar`에서 `mode`와 리전 조작을 빼고 상세 필터(계열, vCPU, 메모리, 최소 점수, 이름, 초기화, 결과 수)만 남긴다.
- [ ] **Step 4: 통과와 전체 확인.** Run: `npm run check && npm run e2e`. Expected: 둘 다 종료 코드 0

### Task 8: 요약 패널

**Files:**
- Create: `packages/web/src/views/status/market/{MarketPulse,GroupBars,Movers,RegionCompare}.tsx`와 CSS Modules, 각 `.test.tsx`
- Modify: `packages/web/src/views/status/StatusView.tsx`와 CSS, `StatusView.test.tsx`, i18n
- Delete: `packages/web/src/views/status/Summary.tsx`와 그 테스트(리전별 요약은 `RegionCompare`와 지수 띠가 대신한다)

**Interfaces:**
- Consumes: Task 4의 `quotesOf`, `breadth`, `movers`, `groupChanges`, `spotIndex`; Task 5의 `Panel`, `ChangeText`, `Stat`
- Produces: `[data-panel="pulse"]`(`[data-count="up" | "flat" | "down"]`, `[data-share]`), `[data-panel="groups"]`(`li[data-group]`), `[data-panel="movers"]`(`input[name="movers"]`, `li[data-type]`의 링크는 그 타입을 연다), `[data-panel="regions"]`(`tr[data-region]`)

- [ ] **Step 1: 실패하는 테스트 작성.** `MarketPulse`: 상승, 보합, 하락 수와 상승 비중을 숫자로 표시하고 분포 막대의 세 구간 폭 합이 100%다. 변동이 전부 `null`이면 숫자 대신 사유 문장을 표시한다(Review Focus 1). `GroupBars`: 막대 길이는 가장 큰 절댓값 평균을 기준으로 하고 방향은 `data-dir`과 부호로도 표시한다. 일반 모드는 분류 이름(i18n), GPU 모드는 GPU 모델 이름이다. `Movers`: 탭을 바꾸면 하락 상위를 표시하고 항목이 없으면 안내 문장을 표시한다. `RegionCompare`: 리전마다 지수, 변동, 상승과 하락 수, 수집 시각. `StatusView`: 한 리전을 선택하면 패널 세 개와 표, `region=all`이면 `RegionCompare`와 표. 요약 패널의 숫자는 상세 필터(`family=m7g`)를 바꿔도 같다.
- [ ] **Step 2: 실패 확인.** Run: `npx vitest run packages/web/src/views/status`. Expected: 새 테스트 FAIL
- [ ] **Step 3: 구현.** 분포 막대와 분류 막대는 CSS로 표현한다(값이 세 개인 한 줄 막대와 순위 목록). 패널 세 개는 1,200px 이상에서 한 줄, 그 미만에서 한 컬럼이다.
- [ ] **Step 4: 통과와 전체 확인.** Run: `npm run check && npm run e2e`. Expected: 둘 다 종료 코드 0

### Task 9: 표, 변동과 미니 차트와 관심 별

**Files:**
- Modify: `packages/web/src/views/status/StatusTable.tsx`와 CSS, `StatusTable.test.tsx`, `StatusView.tsx`, i18n
- Create: `packages/web/src/views/status/Spark.tsx`, `Spark.test.tsx`

**Interfaces:**
- Consumes: Task 5의 `ChangeText`, `StarButton`, `useWatchlist`; Task 7의 `Filters`, `REGION_COLUMNS`, `COMPARE_COLUMNS`
- Produces: 한 리전 컬럼 `별, 타입, vCPU, 메모리, (GPU), 현재가, 변동, 7일, 할인, 점수, 중단`; 비교 컬럼 `별, 타입, vCPU, 메모리, (GPU)`와 리전마다 `현재가, 변동, 점수`; `td[data-col="<short>.change"]`, `td[data-col="<short>.trend"]`, `<Spark values={Array<number | null>} />`

- [ ] **Step 1: ztd-charts `Sparkline` 확인.** 29개 값(앞쪽 `null` 포함)을 96×24로 그리는 작은 테스트를 먼저 쓴다. `null`이 있는 자료를 그리지 못하면 `null`이 아닌 구간만 넘긴다. 값이 2개 미만이면 차트 대신 `-`를 표시한다.
- [ ] **Step 2: 실패하는 테스트 작성.** 변동 셀은 `ChangeText`이고 이전 형식 스냅샷에서는 `-`다(Review Focus 1). `th[data-head="<short>.change"]`의 정렬 버튼이 정렬 키를 바꾼다. 미니 차트 컬럼에는 정렬 버튼이 없다. 별 버튼은 행을 열지 않고 관심 목록만 바꾼다. `watch=1`이면 관심 타입만 표시하고 없으면 안내 문장을 표시한다. `region=all`이면 리전 4곳의 컬럼 묶음이 있다. 타입 화면에서 돌아오면(`open`이 없어지면) 그 타입의 행을 화면에 넣고 포커스를 준다.
- [ ] **Step 3: 실패 확인.** Run: `npx vitest run packages/web/src/views/status`. Expected: 새 테스트 FAIL
- [ ] **Step 4: 구현.** 미니 차트의 선 색은 첫 값과 마지막 값의 방향(`--up`, `--down`, 본문색)이다. 표가 `DetailPanel`과 화면을 나누던 구조를 없앤다.
- [ ] **Step 5: 통과와 전체 확인.** Run: `npm run check && npm run e2e`. Expected: 둘 다 종료 코드 0

### Task 10: 타입 화면

**Files:**
- Create: `packages/web/src/views/type/{TypeView,QuoteHeader,WatchRail,RegionQuotes,CollectedFacts}.tsx`와 CSS Modules, `range.ts`, 각 테스트
- Modify: `packages/web/src/views/status/StatusView.tsx`(`open`이 있으면 `TypeView`), `views/status/detail/AzTable.tsx`(변동 컬럼, 가격 오름차순), `App.tsx`(제목), i18n
- Delete: `packages/web/src/views/status/detail/DetailPanel.tsx`와 CSS와 테스트(검사 항목은 `TypeView.test.tsx`로 옮긴다)

**Interfaces:**
- Consumes: 기존 `HistoryChart`, `PriceHistory`, `ScoreHistory`, `seriesPath`, `chartRows`; Task 1의 `valueAt`; Task 5의 조각; Task 4의 `quotesOf`
- Produces:
  - `minSeries(entries: SeriesEntry[], from: number, to: number): SeriesPoint[]` (AZ 최저가의 계단 시계열), `rangeOf(points: SeriesPoint[]): { low: number; high: number } | null`
  - `[data-view="type"]`, 제목 `h2[tabindex="-1"]`(열면 포커스), `[data-quote]`, `[data-gauge="7d" | "90d"]`, `nav[data-rail]`(`input[name="rail"]` 값 `watch`, `family`), `tr[data-region]`(리전 비교), `a[data-back]`

- [ ] **Step 1: 실패하는 테스트 작성.** `range.ts`: 두 AZ `a: [[0, 3], [10, 1]]`, `b: [[0, 2], [20, 5]]`의 `minSeries(…, 0, 30)`은 `[[0, 2], [10, 1], [20, 1]]`에서 값이 바뀌는 점만 남긴 `[[0, 2], [10, 1]]`이고 `rangeOf`는 `{ low: 1, high: 2 }`, 빈 목록은 `null`. `TypeView`: 큰 현재가와 24시간, 7일 변동, On-Demand, 할인, 점수, 중단, vCPU, 메모리 값이 있다. 게이지는 90일 시리즈 하나로 7일과 90일 범위를 계산하고 최저와 최고가 같으면 `-`다. 리전 Segmented를 바꾸면 `region`이 바뀐다. 관심 탭은 관심 타입, 같은 계열 탭은 같은 계열을 크기 순서로 표시하고 현재 타입에 `aria-current`가 있다. Esc와 "현황으로" 링크는 `open`을 지우고 입력 칸에 포커스가 있을 때의 Esc는 닫지 않는다. 선택한 리전이 제공하지 않는 타입이면 안내 문장과 제공 리전의 표를 표시하고 `/api/series` 요청을 보내지 않는다(Review Focus 5). 카탈로그에 없는 타입이면 안내 문장과 "현황으로" 링크만 표시한다.
- [ ] **Step 2: 실패 확인.** Run: `npx vitest run packages/web/src/views/type packages/web/src/views/status`. Expected: 새 테스트 FAIL
- [ ] **Step 3: 구현.** 배치는 1,200px 이상에서 `관심 목록 240px, 본문, 측면 360px` 세 컬럼, 900px 이상에서 본문과 측면 두 컬럼(관심 목록은 아래), 그 미만에서 한 컬럼이다.
- [ ] **Step 4: 통과와 전체 확인.** Run: `npm run check && npm run e2e`. Expected: 둘 다 종료 코드 0 (`status.spec.ts`와 `a11y.spec.ts`의 상세 패널 기대값은 이 Task에서 타입 화면 기준으로 고친다)

### Task 11: 수집 상태 화면, 문구, 브라우저 테스트

**Files:**
- Modify: `packages/web/src/views/collect/CollectView.tsx`와 CSS와 테스트, `packages/web/e2e/{helpers.ts,status.spec.ts,a11y.spec.ts,prefs.spec.ts,offline.spec.ts}`, `scripts/verify-live.mjs`(필요하면), i18n
- Create: `packages/web/e2e/watch.spec.ts`

- [ ] **Step 1: 실패하는 브라우저 테스트 작성.** `watch.spec.ts`: 별을 누르고 새로 고쳐도 관심 타입이 남고 "관심만"을 켜면 그 타입만 표시한다. `status.spec.ts`: 리전 탭 전환이 주소를 바꾸고 표와 요약 패널이 그 리전을 표시한다, 변동 정렬, 변동 기간 전환, 변동 상위 항목을 누르면 타입 화면이 열린다, 지수 띠 셀을 누르면 그 리전으로 이동한다. `prefs.spec.ts`: 저장값이 없으면 다크로 시작한다. `a11y.spec.ts`: 네 화면(`/`, `/?mode=gpu`, `/?open=g6e.4xlarge`, `/collect`)과 `/?region=all`을 두 테마와 두 언어에서 axe로 검사, 360, 768, 1280, 1760 폭에서 가로 스크롤 없음, 모든 글줄 높이 4px 배수.
- [ ] **Step 2: 실패 확인.** Run: `npm run e2e`. Expected: 새 테스트 FAIL
- [ ] **Step 3: 구현.** `CollectView`는 내용과 선택자를 유지하고 `Panel`로 감싼다. 새 문구 전체를 kor-deslop 패턴과 한영 쌍으로 한 번 점검한다.
- [ ] **Step 4: 화면 확인.** 개발 서버를 실행하고 다크와 라이트, 1440과 390 폭에서 현황, 비교, 타입 화면, 수집 상태를 캡처해 겹침, 넘침, 빈 띠가 없는지 본다. ui-deslop 점검 목록으로 한 번 확인한다.
- [ ] **Step 5: 전체 확인.** Run: `npm run check && npm run e2e`. Expected: 둘 다 종료 코드 0

### Task 12: 배포와 라이브 확인

- [ ] **Step 1: 배포 전 상태.** Run: `kubectl --context icn-eks-01 -n spot-monitor get pods -o wide`와 CronJob 목록(출력은 `sed`로 가린다). Expected: API Pod 2개가 `general` 노드에 있고 백필 Job이 실행 중이 아니다.
- [ ] **Step 2: 이미지.** Run: `scripts/deploy.sh image`. Expected: 새 12자리 태그가 ECR에 있다.
- [ ] **Step 3: 매니페스트.** Run: `scripts/deploy.sh manifests`. Expected: Deployment 롤아웃 완료, CronJob 4개가 새 이미지를 쓴다.
- [ ] **Step 4: 첫 가격 수집 확인.** 다음 `*/10` 실행의 Job이 540초 안에 성공하고 네 리전 레이어에 `window`가 생겼는지 로그와 스냅샷으로 확인한다. 실패하면 이전 태그 `2917eac244cd`로 CronJob을 되돌리고 원인을 찾는다. Expected: Job 성공, 스냅샷의 `trend` 길이 29
- [ ] **Step 5: 라이브 확인.** Run: `node scripts/verify-live.mjs`. Expected: 모든 검사 통과
- [ ] **Step 6: 배포 후 배치.** Step 1과 같은 명령으로 Pod가 프라이빗 서브넷의 `general` 노드에 있는지 확인하고 보고에 넣는다.
