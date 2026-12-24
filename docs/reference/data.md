# Data / 데이터 구성 상세

<a href="#english"><img src="https://img.shields.io/badge/lang-English-blue.svg" alt="English"></a>
<a href="#korean"><img src="https://img.shields.io/badge/lang-한국어-red.svg" alt="Korean"></a>

---

<a id="english"></a>

# English

### 1. Overview
DynamoDB keeps the history of prices and scores, the status of the jobs and the counters. S3 keeps what the screens read as a whole: one snapshot per Region, the catalogs and the forecasts. `packages/store` hides both behind two interfaces, so the same code runs on a local folder.

### 2. Components
| Component | Path | Purpose |
|---|---|---|
| Keys | `packages/store/src/keys.ts` | Every partition key, sort key and object key in one file |
| Table store | `packages/store/src/dynamo.ts` | Reads and writes series, status and counters in DynamoDB |
| Object store | `packages/store/src/s3.ts` | Reads and writes gzip JSON objects in S3, with ETags |
| Local stores | `packages/store/src/file.ts` | Folder in place of S3; `packages/store/src/memory.ts` stands in for the table |
| Record types | `packages/shared/src/records.ts` | Shapes of what is stored |
| Layers and snapshot | `packages/collector/src/snapshot.ts` | Joins the files of the jobs into the snapshot of a Region |

### 3. Key Decisions
- Store only the times at which a value changed -- the same price is not written again every 10 minutes, so there is less to keep and to read. Charts and the forecast fill the hours in between.
- One item per series and UTC day, removed after 90 days -- a chart reads only the days it shows, and 90 days is also what the forecast reads.
- Each job writes its own layer file -- when one job fails, the values of the others are still updated, and two jobs never overwrite each other.
- Point-in-time recovery and deletion protection on the table -- the price history of a Region cannot be collected again after AWS drops it.

### 4. Code Pointers
- `packages/store/src/keys.ts` -- the whole key layout with comments
- `packages/store/src/types.ts` -- the two store interfaces
- `packages/collector/src/layers.ts` -- what each layer file holds
- `packages/shared/src/series.ts` -- day keys, thinning and hourly grid of a series
- `infra/core.yaml` -- the table and the data bucket

### 5. Cross-references
- Related modules: `packages/store`, `packages/shared`, `packages/collector`
- Related ADRs: none yet
- Related runbooks: none yet

---

<a id="korean"></a>

# 한국어

### 1. 개요
DynamoDB는 가격과 score의 이력, 작업 상태, 집계를 보관합니다. S3는 화면이 한꺼번에 읽는 리전별 스냅샷, 카탈로그, 예측을 보관합니다. `packages/store`가 두 저장소를 인터페이스 두 개로 감싸므로 같은 코드가 로컬 폴더에서도 동작합니다.

### 2. 구성요소
| 구성요소 | 경로 | 목적 |
|---|---|---|
| 키 | `packages/store/src/keys.ts` | 모든 파티션 키, 정렬 키, 객체 키를 한 파일에 정의합니다 |
| 테이블 저장소 | `packages/store/src/dynamo.ts` | DynamoDB에서 시계열, 상태, 집계를 읽고 씁니다 |
| 객체 저장소 | `packages/store/src/s3.ts` | S3에서 gzip JSON 객체를 ETag와 함께 읽고 씁니다 |
| 로컬 저장소 | `packages/store/src/file.ts` | S3 대신 쓰는 폴더이며 `packages/store/src/memory.ts`가 테이블을 대신합니다 |
| 레코드 타입 | `packages/shared/src/records.ts` | 저장하는 값의 구조를 정의합니다 |
| 레이어와 스냅샷 | `packages/collector/src/snapshot.ts` | 작업별 파일을 합쳐 리전의 스냅샷을 만듭니다 |

### 3. 주요 결정
- 값이 바뀐 시점만 저장 -- 같은 가격을 10분마다 다시 쓰지 않으므로 보관하고 읽을 양이 적습니다. 그래프와 예측은 그 사이의 시간을 채워서 사용합니다.
- 시계열과 UTC 날짜마다 항목 하나를 두고 90일 뒤 삭제 -- 그래프는 표시할 날짜만 읽고, 예측이 읽는 기간도 90일이기 때문입니다.
- 작업마다 자기 레이어 파일만 기록 -- 한 작업이 실패해도 다른 작업의 값은 갱신되고 두 작업이 서로의 값을 덮어쓰지 않습니다.
- 테이블에 시점 복구와 삭제 방지를 적용 -- AWS가 보관 기간이 지난 가격 이력을 지우면 다시 수집할 수 없기 때문입니다.

### 4. 코드 포인터
- `packages/store/src/keys.ts` -- 설명이 있는 전체 키 구성
- `packages/store/src/types.ts` -- 저장소 인터페이스 두 개
- `packages/collector/src/layers.ts` -- 레이어 파일별 내용
- `packages/shared/src/series.ts` -- 시계열의 날짜 키, 점 줄이기, 시간 간격
- `infra/core.yaml` -- 테이블과 데이터 버킷

### 5. 상호 참조
- 관련 모듈: `packages/store`, `packages/shared`, `packages/collector`
- 관련 ADR: 아직 없음
- 관련 런북: 아직 없음
