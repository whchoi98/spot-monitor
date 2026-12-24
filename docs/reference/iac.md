# Infrastructure as Code / IaC 구현 상세

<a href="#english"><img src="https://img.shields.io/badge/lang-English-blue.svg" alt="English"></a>
<a href="#korean"><img src="https://img.shields.io/badge/lang-한국어-red.svg" alt="Korean"></a>

---

<a id="english"></a>

# English

### 1. Overview
Three CloudFormation stacks hold the AWS resources, and plain manifests hold the Kubernetes objects. `scripts/deploy.sh` applies both, one step at a time, and fills the values of the account in at that moment, so no tracked file holds them.

### 2. Components
| Component | Path | Purpose |
|---|---|---|
| Core stack | `infra/core.yaml` | Image repository, data bucket, table, roles, user pool, secrets, security group, alarms |
| Edge stack | `infra/edge.yaml` | CloudFront distribution and VPC origin |
| Forecast stack | `infra/forecast.yaml` | Serving image repository, model bucket, CodeBuild project, role of the GPU server |
| Manifests | `infra/k8s` | Namespace, API, jobs, Ingress, GPU server and node pool |
| Deployment script | `scripts/deploy.sh` | Steps core, image, manifests, edge, callback, backfill, status and forecast |
| Environment check | `scripts/preflight.sh` | Reads the values of the account and writes `infra/env.local.sh` |
| Removal | `scripts/cleanup.sh` | Deletes everything in the reverse order, only with `--yes` |

### 3. Key Decisions
- Keep real values out of the repository -- it is public. Manifests hold `${VAR}` placeholders, and `scripts/check-identifiers.sh` looks for identifiers before a push.
- Three stacks instead of one -- the edge stack needs the load balancer that the manifests create, and the forecast part can be turned off without touching the site.
- Apply stacks through change sets, with `--dry-run` for every step -- a replacement of the table or the bucket shows up before it happens.
- Tag an image by the content of the files it is built from -- the same sources give the same tag, so an unchanged image is not built again.

### 4. Code Pointers
- `scripts/deploy.sh` -- the comment at the top describes every step
- `infra/core.yaml` -- resources of the core stack, alarms included
- `infra/edge.yaml` -- cache behaviors of the distribution
- `infra/forecast.yaml` -- CodeBuild project that builds the image and copies the model
- `scripts/deploy.test.sh` -- tests of the script with stand-ins for `aws` and `kubectl`

### 5. Cross-references
- Related modules: `infra`, `scripts`
- Related ADRs: none yet
- Related runbooks: [Deploy to production](../runbooks/deploy-production.md)

---

<a id="korean"></a>

# 한국어

### 1. 개요
AWS 자원은 CloudFormation 스택 세 개로, Kubernetes 객체는 매니페스트 파일로 정의합니다. `scripts/deploy.sh`가 단계별로 적용하면서 계정의 실제 값을 채우므로 추적하는 파일에는 그 값이 없습니다.

### 2. 구성요소
| 구성요소 | 경로 | 목적 |
|---|---|---|
| core 스택 | `infra/core.yaml` | 이미지 저장소, 데이터 버킷, 테이블, 역할, 사용자 풀, 비밀값, 보안 그룹, 경보 |
| edge 스택 | `infra/edge.yaml` | CloudFront 배포와 VPC origin |
| forecast 스택 | `infra/forecast.yaml` | 서빙 이미지 저장소, 모델 버킷, CodeBuild 프로젝트, GPU 서버의 역할 |
| 매니페스트 | `infra/k8s` | 네임스페이스, API, 작업, Ingress, GPU 서버, 노드 풀 |
| 배포 스크립트 | `scripts/deploy.sh` | core, image, manifests, edge, callback, backfill, status, forecast 단계 |
| 환경 점검 | `scripts/preflight.sh` | 계정의 값을 읽어 `infra/env.local.sh`를 만듭니다 |
| 삭제 | `scripts/cleanup.sh` | `--yes`가 있을 때만 역순으로 모두 삭제합니다 |

### 3. 주요 결정
- 실제 값을 저장소에 두지 않음 -- 공개 저장소이기 때문입니다. 매니페스트에는 `${VAR}` 자리 표시자를 쓰고 `scripts/check-identifiers.sh`로 푸시하기 전에 식별자를 찾습니다.
- 스택을 하나가 아닌 세 개로 구성 -- edge 스택에는 매니페스트가 만드는 로드 밸런서가 필요하고, 예측은 사이트에 영향을 주지 않고 끌 수 있어야 하기 때문입니다.
- 스택은 change set으로 적용하고 모든 단계에 `--dry-run`을 제공 -- 테이블이나 버킷의 교체를 실행 전에 확인할 수 있습니다.
- 이미지 태그를 빌드에 쓰는 파일의 내용으로 결정 -- 소스가 같으면 태그도 같으므로 바뀌지 않은 이미지는 다시 빌드하지 않습니다.

### 4. 코드 포인터
- `scripts/deploy.sh` -- 맨 위 주석에 모든 단계의 설명이 있음
- `infra/core.yaml` -- 경보를 포함한 core 스택의 자원
- `infra/edge.yaml` -- 배포의 캐시 동작
- `infra/forecast.yaml` -- 이미지를 빌드하고 모델을 복사하는 CodeBuild 프로젝트
- `scripts/deploy.test.sh` -- `aws`와 `kubectl`을 대체 명령으로 바꿔 실행하는 스크립트 테스트

### 5. 상호 참조
- 관련 모듈: `infra`, `scripts`
- 관련 ADR: 아직 없음
- 관련 런북: [운영 배포](../runbooks/deploy-production.md)
