# Frontend / 프론트엔드 구현 상세

<a href="#english"><img src="https://img.shields.io/badge/lang-English-blue.svg" alt="English"></a>
<a href="#korean"><img src="https://img.shields.io/badge/lang-한국어-red.svg" alt="Korean"></a>

---

<a id="english"></a>

# English

### 1. Overview
A React app with one view per screen, a small router of its own and one hook that loads data. It reads only the API of its own origin, keeps the last answer on screen while a refresh fails, and can be installed as a PWA.

### 2. Components
| Component | Path | Purpose |
|---|---|---|
| Shell | `packages/web/src/App.tsx` | Top bar, routes and chat panel |
| App services | `packages/web/src/app` | Router, API client, data hook, preferences, watchlist |
| Status | `packages/web/src/views/status` | Table of types and Regions, market summary, details with charts |
| Search | `packages/web/src/views/find` | Types that fit a size, a run time and a stability |
| GPU and models | `packages/web/src/views/gpu` | GPU types that hold an open-weight model |
| Forecast | `packages/web/src/views/forecast` | Next 7 days of watched types, with measured errors |
| Collection status | `packages/web/src/views/collect` | Last success and error of each job |
| Architecture | `packages/web/src/views/arch` | Explains the system with a map and four flows |
| Service worker | `packages/web/src/pwa` | Offline copy of snapshots and update notice |

### 3. Key Decisions
- Share calculations with the server from source -- the search on the screen and the search tool of the chat return the same rows.
- Keep the last answer when a refresh fails, and show its age -- an old price with its time is more useful than an empty screen.
- Store only snapshots and the instance catalog offline -- status, history and chat answers would be wrong when they are old.

### 4. Code Pointers
- `packages/web/src/App.tsx` -- path to view
- `packages/web/src/app/useResource.ts` -- loading, refresh, error and offline state of one answer
- `packages/web/src/app/router.ts` -- navigation and query values
- `packages/web/src/pwa/swConfig.ts` -- what is cached and what is not
- `packages/web/vite.config.ts` -- build, PWA plugin and proxy to a local API
- `packages/web/e2e` -- Playwright tests of the screens

### 5. Cross-references
- Related modules: `packages/web`, `packages/shared`
- Related ADRs: none yet
- Related runbooks: none yet

---

<a id="korean"></a>

# 한국어

### 1. 개요
화면마다 뷰 하나를 두고 자체 라우터와 데이터를 불러오는 훅 하나를 사용하는 React 앱입니다. 같은 출처의 API만 호출하고, 갱신에 실패하면 마지막 응답을 화면에 유지하며, PWA로 설치할 수 있습니다.

### 2. 구성요소
| 구성요소 | 경로 | 목적 |
|---|---|---|
| 앱 틀 | `packages/web/src/App.tsx` | 상단 막대, 경로, 챗봇 패널을 구성합니다 |
| 공통 기능 | `packages/web/src/app` | 라우터, API 클라이언트, 데이터 훅, 화면 설정, 관심 목록 |
| 현황 | `packages/web/src/views/status` | 타입과 리전의 표, 시장 요약, 그래프가 있는 상세 화면 |
| 조건 검색 | `packages/web/src/views/find` | 크기, 실행 시간, 안정성 조건에 맞는 타입을 찾습니다 |
| GPU와 모델 | `packages/web/src/views/gpu` | 오픈웨이트 모델이 들어가는 GPU 타입을 표시합니다 |
| 예측 | `packages/web/src/views/forecast` | 관심 타입의 향후 7일과 측정한 오차를 표시합니다 |
| 수집 상태 | `packages/web/src/views/collect` | 작업별 마지막 성공 시각과 오류를 표시합니다 |
| 구조 | `packages/web/src/views/arch` | 지도와 흐름 네 가지로 시스템을 설명합니다 |
| 서비스 워커 | `packages/web/src/pwa` | 스냅샷의 오프라인 사본과 새 버전 알림 |

### 3. 주요 결정
- 계산 코드를 서버와 소스 그대로 공유 -- 화면의 검색과 챗봇의 검색 도구가 같은 결과를 반환합니다.
- 갱신에 실패하면 마지막 응답을 유지하고 경과 시간을 표시 -- 시각이 적힌 이전 가격이 빈 화면보다 쓸모 있기 때문입니다.
- 스냅샷과 인스턴스 카탈로그만 오프라인에 저장 -- 상태, 이력, 챗봇 답변은 오래되면 틀린 정보가 되기 때문입니다.

### 4. 코드 포인터
- `packages/web/src/App.tsx` -- 경로와 뷰의 연결
- `packages/web/src/app/useResource.ts` -- 응답 하나의 로딩, 갱신, 오류, 오프라인 상태
- `packages/web/src/app/router.ts` -- 화면 이동과 쿼리 값
- `packages/web/src/pwa/swConfig.ts` -- 캐시하는 것과 하지 않는 것
- `packages/web/vite.config.ts` -- 빌드, PWA 플러그인, 로컬 API로 가는 프록시
- `packages/web/e2e` -- 화면의 Playwright 테스트

### 5. 상호 참조
- 관련 모듈: `packages/web`, `packages/shared`
- 관련 ADR: 아직 없음
- 관련 런북: 아직 없음
