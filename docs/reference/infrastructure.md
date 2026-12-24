# Infrastructure / 인프라 구현 상세

<a href="#english"><img src="https://img.shields.io/badge/lang-English-blue.svg" alt="English"></a>
<a href="#korean"><img src="https://img.shields.io/badge/lang-한국어-red.svg" alt="Korean"></a>

---

<a id="english"></a>

# English

### 1. Overview
The API and the jobs run as Pods in one namespace of an existing, shared Amazon EKS cluster. Visitors reach the API through CloudFront, a VPC origin and an internal load balancer, so nothing in the VPC has a public address. GPU nodes exist only while a forecast runs.

### 2. Components
| Component | Path | Purpose |
|---|---|---|
| App image | `Dockerfile` | Builds one arm64 image that holds the API, the web files and the job CLI |
| API | `infra/k8s/api.yaml` | Deployment with 2 Pods, its Service, probes and disruption budget |
| Collection and forecast jobs | `infra/k8s/cronjobs.yaml` | Six CronJobs that run the same image on a schedule |
| GPU server | `infra/k8s/chronos.yaml` | CronJob that starts Chronos-3 at minute 22, its Service and its NetworkPolicy |
| GPU node pool | `infra/k8s/gpu-nodepool.yaml` | Karpenter node pool for `g6` and `g5`, Spot first and On-Demand second |
| Load balancer | `infra/k8s/ingress.yaml` | Internal ALB that forwards only requests from the CloudFront distribution |
| GPU server image | `serving/chronos/Dockerfile` | amd64 image of the forecast model server, built by CodeBuild |

### 3. Key Decisions
- Start the GPU server for each forecast instead of keeping it on -- the forecast needs the GPU for a few minutes an hour, and an idle GPU node costs the same as a busy one.
- Ask Karpenter for four GPU sizes on Spot and let it fall back to On-Demand -- one size alone is often not available on Spot, and a missed forecast is worse than one On-Demand hour.
- Put the server in a Job and not in a sidecar of the forecast job -- the app image is arm64 and the GPU nodes are amd64, and a Job can end by itself without any right to change the cluster.
- Keep a node pool of its own next to the shared one -- the shared pool belongs to other projects and allows On-Demand only.

### 4. Code Pointers
- `Dockerfile` -- base image pinned by digest, build and runtime stages
- `infra/k8s/chronos.yaml` -- time line of one GPU run and its three time limits
- `infra/k8s/gpu-nodepool.yaml` -- why the pool is named and tainted the way it is
- `infra/k8s/cronjobs.yaml` -- schedules, deadlines and resources of the jobs
- `docs/superpowers/specs/2026-12-24-spot-monitor-gpu-per-run-design.md` -- design of the GPU server for each run, in Korean

### 5. Cross-references
- Related modules: `packages/api`, `packages/collector`, `serving/chronos`
- Related ADRs: none yet
- Related runbooks: [Deploy to production](../runbooks/deploy-production.md)

---

<a id="korean"></a>

# 한국어

### 1. 개요
API와 작업은 기존 공용 Amazon EKS 클러스터의 네임스페이스 하나에서 Pod로 동작합니다. 방문자는 CloudFront, VPC origin, 내부 로드 밸런서를 거쳐 API에 접속하므로 VPC 안에는 공인 주소를 가진 자원이 없습니다. GPU 노드는 예측을 실행하는 동안에만 존재합니다.

### 2. 구성요소
| 구성요소 | 경로 | 목적 |
|---|---|---|
| 앱 이미지 | `Dockerfile` | API, 웹 파일, 작업 CLI가 들어 있는 arm64 이미지 하나를 빌드합니다 |
| API | `infra/k8s/api.yaml` | Pod 2개의 Deployment, Service, 상태 확인, 중단 예산을 정의합니다 |
| 수집과 예측 작업 | `infra/k8s/cronjobs.yaml` | 같은 이미지를 일정에 따라 실행하는 CronJob 6개입니다 |
| GPU 서버 | `infra/k8s/chronos.yaml` | 매시 22분에 Chronos-3를 시작하는 CronJob과 Service, NetworkPolicy입니다 |
| GPU 노드 풀 | `infra/k8s/gpu-nodepool.yaml` | `g6`와 `g5`용 Karpenter 노드 풀이며 Spot을 먼저, On-Demand를 다음으로 사용합니다 |
| 로드 밸런서 | `infra/k8s/ingress.yaml` | CloudFront 배포를 거친 요청만 전달하는 내부 ALB입니다 |
| GPU 서버 이미지 | `serving/chronos/Dockerfile` | CodeBuild가 빌드하는 예측 모델 서버의 amd64 이미지입니다 |

### 3. 주요 결정
- GPU 서버를 계속 켜 두지 않고 예측할 때마다 시작 -- 예측이 GPU를 쓰는 시간은 한 시간에 몇 분이고 쉬는 GPU 노드도 요금은 같기 때문입니다.
- Karpenter에 GPU 크기 네 가지를 Spot으로 요청하고 없으면 On-Demand를 사용 -- 크기 하나만 요청하면 Spot이 없을 때가 많고, 예측을 놓치는 것보다 On-Demand 한 시간이 낫기 때문입니다.
- 서버를 예측 작업의 사이드카가 아닌 별도 Job으로 구성 -- 앱 이미지는 arm64이고 GPU 노드는 amd64이며, Job은 클러스터를 바꾸는 권한 없이 스스로 끝날 수 있기 때문입니다.
- 공용 노드 풀 옆에 전용 노드 풀을 사용 -- 공용 노드 풀은 다른 프로젝트와 함께 쓰고 On-Demand만 허용하기 때문입니다.

### 4. 코드 포인터
- `Dockerfile` -- 다이제스트로 고정한 기반 이미지, 빌드와 실행 단계
- `infra/k8s/chronos.yaml` -- GPU 실행 한 번의 시간 순서와 시간 제한 세 가지
- `infra/k8s/gpu-nodepool.yaml` -- 노드 풀의 이름과 테인트를 정한 이유
- `infra/k8s/cronjobs.yaml` -- 작업의 일정, 시간 제한, 자원
- `docs/superpowers/specs/2026-12-24-spot-monitor-gpu-per-run-design.md` -- 실행할 때마다 GPU 서버를 만드는 설계

### 5. 상호 참조
- 관련 모듈: `packages/api`, `packages/collector`, `serving/chronos`
- 관련 ADR: 아직 없음
- 관련 런북: [운영 배포](../runbooks/deploy-production.md)
