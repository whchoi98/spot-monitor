# Architecture

<a href="#english"><img src="https://img.shields.io/badge/lang-English-blue.svg" alt="English"></a>
<a href="#korean"><img src="https://img.shields.io/badge/lang-한국어-red.svg" alt="Korean"></a>

---

<a id="english"></a>

# English

## System Overview

Spot Monitor is a web app on Amazon EKS that compares EC2 Spot prices, savings, placement scores and interruption bands in four Regions.
It is written in TypeScript on Node.js 24 with a React front end, and a Python server on a GPU node runs the forecast model.
Scheduled jobs read AWS and public data and store it in DynamoDB and S3; the API answers from what is stored, and CloudFront carries the answers to the browser.

## Components

### Ingestion Layer
- **packages/collector/** -- the CLI that the CronJobs run. The jobs are prices (every 10 minutes), scores (minutes 5 and 35), advisor (every 6 hours), catalog and models (once a day).
- **infra/k8s/cronjobs.yaml** -- schedules, deadlines and resources of the jobs. All of them use the image of the API.

### Storage Layer
- **packages/store/** -- S3 and DynamoDB behind two interfaces, with a local folder and an in-memory version for tests and local runs.
- **infra/core.yaml** -- the DynamoDB table (price and score changes for 90 days, job status, counters) and the S3 data bucket (files of each job, a snapshot per Region, catalogs, forecasts).
- **infra/forecast.yaml** -- the S3 bucket with the model files and the image repository of the GPU server.

### Processing Layer
- **packages/collector/src/jobs/forecast.ts** -- the forecast job at minute 25. It reads 90 days of hourly values, stores the next 168 hours as P10, P50 and P90, and measures its own error against simple forecasts.
- **packages/forecast/** -- asks for, checks and stores the explanations of forecasts, for the job and for the API.
- **packages/shared/** -- condition search, GPU fit and survival estimate, used by the screens and by the chat.

### AI/ML Layer
- **serving/chronos/** -- the HTTP server of Chronos-3 on a GPU node. A CronJob starts it at minute 20, and it ends when the forecast job tells it to.
- **packages/api/src/chat/** -- the chat with Claude Haiku 5.5 on Amazon Bedrock. The model looks values up through seven fixed tools, in at most three calls per question.
- **packages/forecast/src/explain.ts** -- explanations by Claude Sonnet 5.5 on Amazon Bedrock. The model makes no forecast value.

### Query Layer
- **packages/api/** -- a Fastify server in 2 Pods. Snapshots and catalogs stay in memory and are read from S3 again every 60 seconds; history, status and visitors come from DynamoDB.

### Presentation Layer
- **packages/web/** -- the React app with the screens status, search, GPU and models, forecast, collection and architecture, in Korean and English. It can be installed as a PWA.
- **infra/edge.yaml** -- the CloudFront distribution and its VPC origin. Only `/assets/*` and `/icons/*` are cached.
- **infra/k8s/ingress.yaml** -- the internal Application Load Balancer. It forwards only requests that came through the distribution.

### Observability Layer
- **packages/collector/src/runJob.ts** -- writes one log line and one status item for each run of a job.
- **infra/core.yaml** -- a metric filter that counts the success lines, 12 alarms that go off when a job stays silent, and the SNS topic they send to.

### Security Layer
- **packages/api/src/plugins/** -- security headers, sessions and the request limit.
- **packages/api/src/data/visitorPass.ts** -- the signed pass of a visitor for requests that cost a model call.
- **infra/core.yaml** -- Pod Identity roles, the secrets, and the Cognito user pool that is used when the site is not public.
- **infra/k8s/chronos.yaml** -- the NetworkPolicy that lets only the forecast job reach the GPU server.

## Full Architecture Diagram

Requests go down from the browser to the stored values, jobs and forecasts write those values from the middle row, and security and observability apply to every layer.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/architecture/build/02-layers-en_16x9_dark.png">
  <img src="images/architecture/build/02-layers-en_16x9_light.png" alt="Presentation Layer with browser, CloudFront and internal ALB; Query Layer with chat loop, cached objects and API; Ingestion Layer with collection jobs; Processing Layer with forecast job; AI/ML Layer with Chronos-3 and Amazon Bedrock; Storage Layer with DynamoDB, two S3 buckets and Amazon ECR; Security Layer; Observability Layer">
</picture>

## Data Flow Summary

A value goes from a data source through a collection job into DynamoDB and S3, and from there through the API, the load balancer and CloudFront to the browser. The forecast job reads the history and adds the next 7 days once an hour.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/architecture/build/01-critical-path-en_16x9_dark.png">
  <img src="images/architecture/build/01-critical-path-en_16x9_light.png" alt="Data sources, collection jobs, DynamoDB and S3, API, internal load balancer, CloudFront, browser; below them S3 for models, Chronos-3 server, forecast job, Claude Sonnet 5.5 and Claude Haiku 5.5; at the bottom the start minutes of the jobs in one hour">
</picture>

## Infrastructure

### Deployment Region
- `ap-northeast-2` (Seoul) for the cluster, the stores and the models' inference profile. The data covers `us-east-1` (N. Virginia), `us-west-2` (Oregon), `ap-northeast-1` (Tokyo) and `ap-northeast-2`.

### Modules / Resources
| Module | Resources | Description |
|--------|-----------|-------------|
| `infra/core.yaml` | ECR, S3, DynamoDB, Cognito, Secrets Manager, security group, IAM roles, CloudWatch alarms, SNS | Everything the API and the jobs need |
| `infra/edge.yaml` | CloudFront distribution, VPC origin | Public entry, deployed after the load balancer exists |
| `infra/forecast.yaml` | ECR, S3, CodeBuild, IAM roles | Image and model files of the GPU server |
| `infra/k8s/` | Deployment, 7 CronJobs, Ingress, NetworkPolicy, Karpenter NodePool | Workloads in the namespace `spot-monitor` |

### Deployed Resources
- Site: `https://<distribution domain>`. The repository is public, so the address is not written here; `scripts/deploy.sh status` prints it.

## Key Design Decisions

- Build snapshots ahead and answer from memory -- more visitors do not mean more database reads for the tables, and a table shows at once. A new snapshot takes up to about 2 minutes to reach a screen.
- Store only the times at which a value changed -- the same value is not stored again every 10 minutes. Charts and the model fill the hours between those times.
- Store the result of each job by itself -- when one job fails, the values of the others are still updated. Values differ in age, so the screens show when each was collected.
- Compute forecasts ahead, every hour -- no visitor waits for the GPU server, and the number of visitors does not change its load.
- Run the GPU server only during a forecast, on Spot first -- the forecast needs a few minutes of an hour, and an idle GPU node costs as much as a busy one.
- Numbers from Chronos-3 and words from Claude -- the language model makes no forecast value, so every forecast on screen can be checked against the actual value.
- Always compare with simple forecasts -- visitors can see for themselves whether the model beats a simple method, also where it does not.
- Keep the load balancer internal behind a CloudFront VPC origin -- nothing in the VPC has a public address, and nobody can go around CloudFront.

---

<a id="korean"></a>

# 한국어

## 시스템 개요

Spot Monitor는 4개 리전의 EC2 Spot 가격, 할인율, placement score, 중단 빈도 구간을 비교하는 Amazon EKS 기반 웹앱입니다.
서버와 화면은 Node.js 24의 TypeScript와 React로 작성했고, 예측 모델은 GPU 노드의 Python 서버에서 실행합니다.
정해진 시각에 실행되는 작업이 AWS와 공개 데이터를 읽어 DynamoDB와 S3에 저장하고, API는 저장된 값으로 응답하며, CloudFront가 응답을 브라우저에 전달합니다.

## 구성 요소

### 수집 계층
- **packages/collector/** -- CronJob이 실행하는 CLI입니다. 작업은 prices(10분마다), scores(매시 5분과 35분), advisor(6시간마다), catalog와 models(하루 한 번)입니다.
- **infra/k8s/cronjobs.yaml** -- 작업의 일정, 시간 제한, 자원입니다. 모든 작업이 API와 같은 이미지를 사용합니다.

### 저장 계층
- **packages/store/** -- S3와 DynamoDB를 인터페이스 두 개로 감쌉니다. 테스트와 로컬 실행에는 로컬 폴더와 메모리 버전을 사용합니다.
- **infra/core.yaml** -- DynamoDB 테이블(가격과 score의 변경 시점 90일, 작업 상태, 집계)과 S3 데이터 버킷(작업별 파일, 리전별 스냅샷, 카탈로그, 예측)입니다.
- **infra/forecast.yaml** -- 모델 파일이 있는 S3 버킷과 GPU 서버의 이미지 저장소입니다.

### 처리 계층
- **packages/collector/src/jobs/forecast.ts** -- 매시 25분의 예측 작업입니다. 시간 단위 값 90일을 읽어 향후 168시간을 P10, P50, P90으로 저장하고 오차를 단순 예측과 비교합니다.
- **packages/forecast/** -- 예측 설명을 요청하고 검사하고 저장합니다. 예측 작업과 API가 함께 사용합니다.
- **packages/shared/** -- 조건 검색, GPU 적합성, 유지 확률 계산입니다. 화면과 챗봇이 함께 사용합니다.

### AI/ML 계층
- **serving/chronos/** -- GPU 노드에서 동작하는 Chronos-3의 HTTP 서버입니다. CronJob이 매시 20분에 시작하고 예측 작업이 알리면 종료됩니다.
- **packages/api/src/chat/** -- Amazon Bedrock의 Claude Haiku 5.5를 사용하는 챗봇입니다. 모델은 정해진 도구 일곱 개로 값을 조회하고 질문 하나에 최대 세 번 호출됩니다.
- **packages/forecast/src/explain.ts** -- Amazon Bedrock의 Claude Sonnet 5.5가 만드는 설명입니다. 이 모델은 예측값을 만들지 않습니다.

### 조회 계층
- **packages/api/** -- Pod 2개로 동작하는 Fastify 서버입니다. 스냅샷과 카탈로그는 메모리에 두고 60초마다 S3에서 다시 읽으며, 이력과 상태와 방문자 수는 DynamoDB에서 읽습니다.

### 프레젠테이션 계층
- **packages/web/** -- 현황, 조건 검색, GPU와 모델, 예측, 수집 상태, 구조 화면이 있는 React 앱입니다. 한국어와 영어를 지원하고 PWA로 설치할 수 있습니다.
- **infra/edge.yaml** -- CloudFront 배포와 VPC origin입니다. `/assets/*`와 `/icons/*`만 캐시합니다.
- **infra/k8s/ingress.yaml** -- 내부 Application Load Balancer입니다. 배포를 거친 요청만 전달합니다.

### 관측 계층
- **packages/collector/src/runJob.ts** -- 작업을 실행할 때마다 로그 한 줄과 상태 항목 하나를 기록합니다.
- **infra/core.yaml** -- 성공 로그를 세는 지표 필터, 작업의 성공 기록이 없을 때 울리는 경보 12개, 경보를 받는 SNS 토픽입니다.

### 보안 계층
- **packages/api/src/plugins/** -- 보안 헤더, 세션, 요청 한도입니다.
- **packages/api/src/data/visitorPass.ts** -- 모델 호출 비용이 드는 요청에 쓰는 방문자의 서명된 패스입니다.
- **infra/core.yaml** -- Pod Identity 역할, 비밀값, 사이트를 공개하지 않을 때 쓰는 Cognito 사용자 풀입니다.
- **infra/k8s/chronos.yaml** -- 예측 작업만 GPU 서버에 접속하게 하는 NetworkPolicy입니다.

## 전체 아키텍처 다이어그램

요청은 브라우저에서 저장된 값까지 아래로 내려가고, 가운데 줄의 작업과 예측이 그 값을 기록하며, 보안과 관측은 모든 계층에 적용됩니다.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/architecture/build/02-layers-ko_16x9_dark.png">
  <img src="images/architecture/build/02-layers-ko_16x9_light.png" alt="브라우저, CloudFront, 내부 ALB가 있는 프레젠테이션 계층, 챗봇 처리, 캐시한 객체, API가 있는 조회 계층, 수집 작업이 있는 수집 계층, 예측 작업이 있는 처리 계층, Chronos-3와 Amazon Bedrock이 있는 AI/ML 계층, DynamoDB, S3 버킷 두 개, Amazon ECR이 있는 저장 계층, 보안 계층, 관측 계층">
</picture>

## 데이터 흐름 요약

값은 데이터 원본에서 수집 작업을 거쳐 DynamoDB와 S3에 저장되고, API와 로드 밸런서와 CloudFront를 거쳐 브라우저에 표시됩니다. 예측 작업은 매시간 한 번 이력을 읽어 향후 7일을 추가합니다.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/architecture/build/01-critical-path-ko_16x9_dark.png">
  <img src="images/architecture/build/01-critical-path-ko_16x9_light.png" alt="데이터 원본, 수집 작업, DynamoDB와 S3, API, 내부 로드 밸런서, CloudFront, 브라우저 순서의 흐름, 그 아래에 모델용 S3, Chronos-3 서버, 예측 작업, Claude Sonnet 5.5, Claude Haiku 5.5, 맨 아래에 한 시간 동안의 작업 시작 시각">
</picture>

## 인프라

### 배포 리전
- 클러스터, 저장소, 모델의 inference profile은 `ap-northeast-2`(서울)에 있습니다. 데이터는 `us-east-1`(버지니아 북부), `us-west-2`(오레곤), `ap-northeast-1`(도쿄), `ap-northeast-2`를 대상으로 합니다.

### 모듈 / 리소스
| 모듈 | 리소스 | 설명 |
|------|--------|------|
| `infra/core.yaml` | ECR, S3, DynamoDB, Cognito, Secrets Manager, 보안 그룹, IAM 역할, CloudWatch 경보, SNS | API와 작업에 필요한 모든 자원 |
| `infra/edge.yaml` | CloudFront 배포, VPC origin | 공개 진입점이며 로드 밸런서가 만들어진 뒤 배포 |
| `infra/forecast.yaml` | ECR, S3, CodeBuild, IAM 역할 | GPU 서버의 이미지와 모델 파일 |
| `infra/k8s/` | Deployment, CronJob 7개, Ingress, NetworkPolicy, Karpenter NodePool | 네임스페이스 `spot-monitor`의 워크로드 |

### 배포된 리소스
- 사이트: `https://<distribution domain>`. 공개 저장소이므로 주소를 적지 않습니다. `scripts/deploy.sh status`가 주소를 출력합니다.

## 주요 설계 결정

- 스냅샷을 미리 만들어 메모리에서 응답 -- 방문자가 늘어도 표를 위한 데이터베이스 조회가 늘지 않고 표가 바로 표시됩니다. 새 스냅샷이 화면에 나올 때까지 최대 2분 정도 걸립니다.
- 값이 바뀐 시점만 저장 -- 같은 값을 10분마다 다시 저장하지 않습니다. 그래프와 모델은 그 사이의 시간을 채워서 사용합니다.
- 작업마다 결과를 따로 저장 -- 한 작업이 실패해도 다른 작업의 값은 갱신됩니다. 값마다 수집 시각이 달라 화면에 시각을 함께 표시합니다.
- 예측을 매시간 미리 계산 -- 방문자는 GPU 서버를 기다리지 않고 방문자 수가 GPU 사용량에 영향을 주지 않습니다.
- GPU 서버는 예측하는 동안에만 실행하고 Spot을 먼저 사용 -- 예측이 GPU를 쓰는 시간은 한 시간에 몇 분이고 쉬는 GPU 노드도 요금은 같습니다.
- 숫자는 Chronos-3, 설명은 Claude가 담당 -- 언어 모델이 예측값을 만들지 않으므로 화면의 모든 예측을 실제 값과 비교할 수 있습니다.
- 단순 예측과 항상 비교 -- 모델이 단순한 방법보다 나은지, 낫지 않은 경우는 어디인지 방문자가 직접 확인할 수 있습니다.
- 로드 밸런서를 CloudFront VPC origin 뒤에 내부용으로 배치 -- VPC 안에 공인 주소를 가진 자원이 없고 CloudFront를 우회할 수 없습니다.
