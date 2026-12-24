# API / API 구성 상세

<a href="#english"><img src="https://img.shields.io/badge/lang-English-blue.svg" alt="English"></a>
<a href="#korean"><img src="https://img.shields.io/badge/lang-한국어-red.svg" alt="Korean"></a>

---

<a id="english"></a>

# English

### 1. Overview
A Fastify server that answers the browser from stored values and serves the built web files. Snapshots and catalogs stay in memory and are read from S3 again every 60 seconds; history, status and visitors come from DynamoDB. The endpoints are listed in [docs/api-reference.md](../api-reference.md).

### 2. Components
| Component | Path | Purpose |
|---|---|---|
| Application | `packages/api/src/app.ts` | Puts plugins, routes and stores together |
| Configuration | `packages/api/src/config.ts` | Reads and checks every environment variable |
| Routes | `packages/api/src/routes` | One file per group of endpoints |
| Object cache | `packages/api/src/data/objectCache.ts` | Keeps the gzip bytes of snapshots and catalogs in memory |
| Plugins | `packages/api/src/plugins` | Security headers, sessions, request limit, static files |
| Chat | `packages/api/src/chat` | Model loop, tools and limits of the chat |

### 3. Key Decisions
- Answer from memory with the stored gzip bytes -- more visitors do not mean more reads for the tables, and nothing is parsed or compressed for each request.
- No call to EC2 or the GPU server during a request -- the quotas of those calls are small and belong to the account, not to a visitor.
- Check a costly request in a fixed order: origin, visitor pass, body, limits, model -- the cheap checks refuse most of what should not reach the model.

### 4. Code Pointers
- `packages/api/src/app.ts` -- which hook and plugin applies to which routes
- `packages/api/src/config.ts` -- defaults and allowed values
- `packages/api/src/routes/cached.ts` -- ETag, 304 and data age of a stored object
- `packages/api/src/routes/series.ts` -- query checks and point limit of the history
- `packages/api/src/routes/chat.ts` -- the order of the checks before a model call

### 5. Cross-references
- Related modules: `packages/api`, `packages/store`, `packages/shared`, `packages/forecast`
- Related ADRs: none yet
- Related runbooks: none yet

---

<a id="korean"></a>

# 한국어

### 1. 개요
저장된 값으로 브라우저에 응답하고 빌드된 웹 파일을 제공하는 Fastify 서버입니다. 스냅샷과 카탈로그는 메모리에 두고 60초마다 S3에서 다시 읽으며, 이력과 상태와 방문자 수는 DynamoDB에서 읽습니다. 엔드포인트 목록은 [docs/api-reference.md](../api-reference.md)에 있습니다.

### 2. 구성요소
| 구성요소 | 경로 | 목적 |
|---|---|---|
| 애플리케이션 | `packages/api/src/app.ts` | 플러그인, 라우트, 저장소를 조립합니다 |
| 설정 | `packages/api/src/config.ts` | 모든 환경 변수를 읽고 검사합니다 |
| 라우트 | `packages/api/src/routes` | 엔드포인트 묶음마다 파일 하나입니다 |
| 객체 캐시 | `packages/api/src/data/objectCache.ts` | 스냅샷과 카탈로그의 gzip 바이트를 메모리에 보관합니다 |
| 플러그인 | `packages/api/src/plugins` | 보안 헤더, 세션, 요청 한도, 정적 파일을 처리합니다 |
| 챗봇 | `packages/api/src/chat` | 챗봇의 모델 호출, 도구, 한도를 처리합니다 |

### 3. 주요 결정
- 저장된 gzip 바이트를 메모리에서 응답 -- 방문자가 늘어도 표를 위한 조회가 늘지 않고, 요청마다 해석하거나 압축하지 않습니다.
- 요청 중에는 EC2와 GPU 서버를 호출하지 않음 -- 그 호출의 할당량은 작고 방문자가 아닌 계정에 속하기 때문입니다.
- 비용이 드는 요청을 출처, 방문자 패스, 본문, 한도, 모델 순서로 검사 -- 비용이 적은 검사가 모델까지 가지 않아야 할 요청을 먼저 거절합니다.

### 4. 코드 포인터
- `packages/api/src/app.ts` -- 라우트별로 적용되는 훅과 플러그인
- `packages/api/src/config.ts` -- 기본값과 허용하는 값
- `packages/api/src/routes/cached.ts` -- 저장된 객체의 ETag, 304, 데이터 경과 시간
- `packages/api/src/routes/series.ts` -- 이력 조회의 검사와 점 개수 제한
- `packages/api/src/routes/chat.ts` -- 모델 호출 전 검사 순서

### 5. 상호 참조
- 관련 모듈: `packages/api`, `packages/store`, `packages/shared`, `packages/forecast`
- 관련 ADR: 아직 없음
- 관련 런북: 아직 없음
