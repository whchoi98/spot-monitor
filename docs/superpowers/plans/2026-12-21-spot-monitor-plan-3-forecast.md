# Spot Monitor 계획 3: 예측 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 모든 타입의 AZ별 Spot 가격과 리전별 placement score의 24시간 뒤와 7일 뒤 범위(추정)를 한 시간마다 만들고 그 숫자를 읽은 설명과 권고 AZ를 요청할 때 만들어 "예측" 화면(`/forecast`)에 지난 오차와 함께 표시한다.

**Architecture:** 숫자는 Chronos-3가 만들고 Sonnet 5.5는 설명과 권고만 만든다. Chronos-3는 클러스터 `icn-eks-01`의 네임스페이스 `spot-monitor`에 있는 Deployment `spot-monitor-chronos`(Pod 1개, 상시, 공용 NodePool `gpu`의 On-Demand GPU 노드 1대)에서 동작한다. 이 Pod는 Python HTTP 서버(`serving/chronos`)이고 시작할 때 S3의 모델 사본을 읽으며 ClusterIP Service(8080)로 `POST /predict`를 받는다. 수집 CronJob `spot-monitor-forecast`(collector CLI `forecast`)가 한 시간마다 가격과 점수 이력을 1시간 간격 값으로 바꿔 이 Service로 보내고 받은 분위수(P10, P50, P90)를 리전별 S3 객체로 쓴다. 같은 작업이 하루 한 번 예측을 이력으로 남기고 목표 시각이 지난 예측을 실제 값과 비교해 오차 집계 객체를 쓰고 설정 목록의 설명을 만든다. API는 객체 캐시로 숫자를 읽고(`GET /api/forecast`), 방문자가 누른 "설명 실행"만 Sonnet 5.5를 호출한다(`POST /api/forecast/explain`). 설명과 호출 한도는 DynamoDB에 저장한다. Sonnet 호출, 한도, 설명 기록은 API와 collector가 함께 쓰므로 새 패키지 `packages/forecast`에 둔다. 서빙 이미지는 amd64 GPU 이미지라 dev box(arm64)에서 만들지 못하고 CodeBuild가 만든다. 공개 API는 서빙 서버를 호출하지 않는다.

**Tech Stack:** 앱은 기존과 같다(TypeScript 7, Vitest 5, zod 4, fastify 5, React 19, ztd-charts 0.14.0, CSS Modules, Playwright, axe). npm 의존성은 늘지 않는다(서빙 호출은 Node 24의 `fetch`). `@anthropic-ai/bedrock-sdk` 1.4.0은 API 패키지에서 `packages/forecast`로 옮긴다. 서빙 서버는 Python 3.12 이미지에서 `chronos-forecasting` 3.0.0(`Chronos3Pipeline`), `torch`, `boto3`를 쓰고 HTTP는 표준 라이브러리로 처리한다. 새 스택은 `spot-monitor-forecast`(`infra/forecast.yaml`: ECR 저장소, 모델 버킷, CodeBuild 프로젝트, 서빙 Pod의 역할)다.

**Spec:** `docs/superpowers/specs/2026-12-19-spot-monitor-design.md`의 5.5(예측), 5.3(API), 5.2(저장), 6.4(예측 화면), 11(위험). 공개 방식과 방문자 쿠키는 `docs/superpowers/specs/2026-12-20-spot-monitor-finder-public-design.md`의 4.8, 4.9를 따른다.

## 범위와 전제

**사용자가 2026-12-21에 정한 것.** "Chronos-3을 기반으로 Sonnet 5.5와 연계해서 예측할 수 있나요?", "비용 제한을 풉니다.", "가격과 점수를 포함한 예측이 필요합니다.", "EKS 직접 서빙으로 구현 . On Demand". 마지막 말은 "SageMaker 사용도 고려." 뒤에 주 세션이 SageMaker 엔드포인트와 EKS 직접 서빙의 비교를 보여 주고 받은 답이고 그 전의 SageMaker 안을 대신한다. 배포 승인은 아니다. 비용 제한 해제는 이 프로젝트에 적용한다고 읽었다(주 세션의 해석이고 확인받지 않았다).

AWS 변경은 여전히 묶음 승인 한 번이 필요하다.

**2026-12-21에 확인한 사실** (코드와 템플릿을 읽고 읽기 전용 명령으로 조회).

- `infra/core.yaml`: API 역할과 collector 역할 모두 Sonnet 5.5 호출 권한이 있다. API 역할은 버킷 읽기(`s3:GetObject`)와 테이블 `GetItem, PutItem, UpdateItem, DeleteItem, Query`를, collector 역할은 버킷 `GetObject, PutObject`와 테이블 `GetItem, PutItem, UpdateItem, Query, BatchWriteItem`을 갖는다. API Pod는 S3에 쓰지 못하므로 API가 만드는 기록은 DynamoDB에 둔다. 이 계획은 `infra/core.yaml`을 바꾸지 않는다.
- 계획 1 Task 2(2026-12-19)의 측정: 클라이언트는 `AnthropicBedrock`(`bedrock-runtime`)과 `global.anthropic.claude-sonnet-5-5`, 구조화된 출력은 `messages.parse`와 `zodOutputFormat`이다. Mantle 엔드포인트는 서울에서 404였다. collector 역할의 Sonnet 호출은 아직 확인하지 않았다.
- 방문자 쿠키 `sm_visitor`의 Path는 `/api/presence`다. 다른 API 경로의 요청에는 전달되지 않는다.
- 관심 목록은 이미 브라우저에 있다. `packages/web/src/app/watchlist.ts`가 타입 이름만 `localStorage`의 `sm.watch`에 저장한다(최대 200개). 리전은 저장하지 않는다.
- ztd-charts 0.14.0의 `LineChart`는 `lower`, `upper`(범위 띠), `bandFrom: "forecast"`, `annotations`의 `type: "forecast"`와 `from`(그 시점부터 점선)을 받는다. `Heatmap`은 `x`, `y`, `value`를 받는다. 범위 차트를 선 세 개로 대신할 필요가 없다.
- CloudFront의 origin 응답 대기는 60초, ALB 유휴 시간은 120초다. `TableStore`에는 삭제, 개수 제한 조회, 역순 조회가 없다. `addToItem`은 숫자 필드를 원자적으로 더하고 새 값을 반환한다.
- 가격 시계열의 키는 `P#<region>#<type>#<AZ 이름>`, 점수 시계열의 키는 `S#<region>#<configId>#region`이다. 시계열은 값이 바뀐 시점만 저장한다. 점수 이력은 2026-12-20에 시작했다.
- 기존 CronJob의 시작 분은 prices `*/10`, scores `5,35`, advisor `15`, catalog `40`, models `50`이다. Pod 템플릿은 `general` NodePool, 주입 거부 주석, 비루트 사용자 65532, 읽기 전용 루트와 `/tmp`를 쓴다(`infra.test.mjs`가 검사한다).
- 데이터 버킷의 수명 주기 규칙은 미완료 업로드 정리뿐이고 collector 역할에 `s3:DeleteObject`가 없다.
- Sonnet 5.5는 `thinking: {type: "disabled"}`, `budget_tokens`, 강제 `tool_choice`, 기본값이 아닌 sampling 값을 400으로 거부한다. `effort` 기본값은 `high`다. `stop_reason: "refusal"`은 HTTP 200으로 온다. Bedrock에는 서버 측 fallback이 없다(`claude-api` skill의 문서 기준).
- 공용 NodeClass `accelerator`: AMI 별칭 `al2023@v20261119`, 루트 볼륨 gp3 200 GiB(처리량 250 MiB/s), 서브넷 4개가 모두 private이다(기본 경로가 NAT). GPU 노드는 지금 0대이고 GPU를 요청한 Pod도 없다.
- 클러스터는 NetworkPolicy를 적용한다(VPC CNI의 `enable-network-policy-controller: true`, 노드 에이전트의 `--enable-network-policy=true`. 기존 정책은 `argocd`의 4개다). 클러스터 VPC에는 S3와 DynamoDB의 gateway 엔드포인트, ECR(`ecr.api`, `ecr.dkr`)과 CloudWatch Logs의 interface 엔드포인트가 있어 이미지 pull과 모델 읽기가 NAT를 거치지 않는다.
- `kube-system`의 DaemonSet 9개가 GPU 노드에서도 실행된다(`aws-node`, `kube-proxy`, CSI 3개, Pod Identity 에이전트, 노드 모니터링 에이전트, `dcgm-server`, `nvidia-device-plugin`). 다른 네임스페이스의 DaemonSet(CloudWatch, GuardDuty 에이전트 등)이 GPU 노드를 선택하는지와 요청 합계는 조회하지 않았다. Task 1B가 노드의 남은 용량으로 확인한다.
- Hugging Face(토큰 없이 조회): `amazon/chronos-3-base`의 리비전은 `b65dbfd2bd25406babf520e5da5a13a5e94beca2`이고 `model.safetensors`가 946,782,092바이트다. `amazon/chronos-3-large`는 `712f5c0eb6bb6a182ae2a6e2c74a13f5e9698b66`, 3,015,053,300바이트다. 둘 다 접근 제한이 없고 Apache-2.0이며 `dtype`은 float16이다. 한 번에 예측하는 길이는 최대 1,024 스텝이다(`max_output_patches` 64, 패치 16).
- 모델 카드의 사용법: `pip install "chronos-forecasting>=3.0"`, `Chronos3Pipeline.from_pretrained(<경로>, device_map="cuda")`, `predict_df(context_df, prediction_length=..., quantile_levels=[...], id_column=..., target=...)`. 분위수는 0.001~0.999의 103개이고 0.1, 0.5, 0.9가 있다. PyPI의 `chronos-forecasting` 3.0.0은 Python 3.10 이상, `torch` 2.7 이상, `transformers` 5 이상을 요구한다.
- 모델의 설정 파일에 텍스트 조정용 임베딩 모델(`Qwen/Qwen3-Embedding-0.6B`)이 적혀 있다. 텍스트를 쓰지 않을 때 이 모델 없이 로드되는지는 확인하지 않았다(Task 1B).
- 서울 On-Demand(Linux, 2026-12-01 적용): `g6.xlarge` 0.9896, `g6.2xlarge` 1.2021, `g5.xlarge` 1.2370, `g5.2xlarge` 1.4903 USD/h. 넷 모두 GPU 메모리가 24 GB다. gp3는 GB당 월 0.0912 USD이고 125 MiB/s를 넘는 처리량은 MiB/s당 월 0.0456 USD다. CodeBuild `general1.large`는 분당 0.02 USD다.
- `scripts/cleanup.sh`는 이름이 `spot-monitor`로 시작하는 버킷만 비우고 스택의 태그 `Project=spot-monitor`를 삭제 전에 확인한다. core의 ECR 저장소는 `EmptyOnDelete: true`다. `scripts/pause.sh`는 CronJob의 `suspend`만 바꾼다. `deploy.sh status`는 두 스택과 CronJob만 출력한다.
- `scripts/verify-live.mjs`는 모든 Pod가 NodePool `general`의 노드에 있는지 검사한다(`placementProblems`). `infra.test.mjs`도 `infra/k8s`의 Pod 템플릿 7개 모두에 `general`을 요구한다. `deploy.sh`의 `image_tag`는 `.dockerignore`를 해시에 넣는다.
- dev box에 `zip`, `jq`, `docker`, `python3`(3.9.25)가 있다. `npm test`는 `vitest run`, `check-identifiers.test.sh`, `deploy.test.sh` 순서다.

**주 세션이 2026-12-21에 조회한 내용** (읽기 전용 명령과 AWS Price List. Task 1B의 배포와 측정으로 다시 확인한다).

- 공용 NodePool `gpu`: amd64, On-Demand만, 계열 g6e와 g6와 g5, taint `nvidia.com/gpu=true:NoSchedule`, 라벨 `node-pool: gpu`, 한도 `nvidia.com/gpu: 4`(사용 0), 빈 노드는 10분 뒤 제거(`WhenEmpty`), `expireAfter` 720h, NodeClass `accelerator`. DaemonSet `nvidia-device-plugin`이 `node-pool=gpu`를 선택한다. KEDA는 없다. 공용 NodePool, NodeClass, add-on은 바꾸지 않는다(추가만 한다).
- dev box의 Docker는 linux/arm64만 빌드한다(QEMU binfmt가 없고 설정을 바꾸지 않는다). dev box의 Python은 3.9.25, uv는 0.10.9다(`uv cache clean`과 `prune`은 금지).
- `infra/core.yaml`은 역할 2개를 `AWS::EKS::PodIdentityAssociation`으로 연결한다. `infra/k8s`에 NetworkPolicy는 없다.
- CloudFront 기본 동작은 Managed-CachingDisabled와 Managed-AllViewer라서 `/api/*` 요청의 헤더와 쿠키가 모두 origin으로 전달된다.
- 예측 대상은 가격 시계열 1만~1만 7천 개(추정)와 점수 시계열 592개다.
- Chronos-3는 분위수가 서로 교차하지 않고 컨텍스트는 최대 32,768 스텝이다. 결측과 불규칙 간격의 처리는 카드에 없다.

**설계 문서와 다르게 정한 것.** 사용자 확인이 필요한 항목이다.

1. 숫자는 Chronos-3가 예측하고 Sonnet 5.5는 설명과 권고만 만든다. 설계 5.5는 Sonnet이 AZ별 하한, 중앙, 상한을 직접 반환한다. 사용자가 Chronos-3와 Sonnet 5.5의 연계를 물었다. 바꾼 이유는 세 가지다. 시계열 모델의 분위수는 같은 입력에 같은 값을 반환해 오차를 평가하기 쉽다. 숫자를 미리 만들므로 요청할 때의 호출이 짧은 설명 하나로 줄어든다. 대상이 관심 목록에서 타입 전체로 넓어진다.
2. Chronos-3는 EKS에서 직접 서빙한다(사용자 결정). 상시 동작하는 Pod 1개가 공용 NodePool `gpu`의 On-Demand 노드 1대를 쓰고 그 노드가 있는 동안 시간당 0.9896 USD(`g6.xlarge`)가 든다. 하루 한 번 갱신하면 24시간 뒤 예측이 최대 24시간 묵은 값이 되므로 한 시간마다 갱신한다. 상시 실행은 주 세션의 결정이고 실행할 때만 Pod를 만드는 방식은 사용자 질문에 선택지로 남긴다. 설계의 비용 상한(Bedrock 제외 월 100 USD)은 사용자가 풀었다.
3. placement score도 예측한다. 설계는 점수 이력이 14일 이상일 때만 시간대와 요일 평균으로 예측하고 그 전에는 "점수 이력 N일 누적 중, 14일부터 예측"을 표시한다. 이 계획은 관측이 5개 이상이면 Chronos-3로 예측하고 이력이 14일 미만이면 "이력 14일 미만: 참고용"을 함께 표시한다. 시간대와 요일별 평균은 이력이 14일 이상일 때 보조 표시(Heatmap)로 남긴다.
4. 예측 대상은 관심 목록이 아니라 가격 시계열이 있는 모든 타입과 AZ, 모든 점수 구성이다. 서빙 Service는 `forecast` 작업의 Pod만 호출한다. API에는 서빙 서버의 주소가 없고 NetworkPolicy가 다른 Pod의 연결을 막는다. 공개 사이트의 방문자가 GPU 호출을 시작할 수 없게 하기 위해서다.
5. 로그인이 없다(`ACCESS=public`). 한도의 "사용자"는 방문자 쿠키다. 유효한 방문자 쿠키가 없는 요청은 설명을 새로 실행하지 못한다. 저장된 숫자와 설명은 누구나 읽는다.
6. 관심 목록은 서버에 저장하지 않는다. `/api/watchlist`를 만들지 않고 기존 `sm.watch`를 그대로 쓴다. 이 목록에는 리전이 없으므로 예측 화면이 리전을 선택하게 하고 관심 타입마다 그 리전의 카드 하나를 표시한다.
7. Sonnet 설명은 두 경로로 만든다. 하루 한 번 설정 파일 `packages/collector/src/config/forecast.json`의 8쌍을 자동으로 만들고 나머지는 방문자가 "설명 실행"을 누를 때 만든다. 설계의 "관심 목록 하루 실행"은 없다.
8. 한도는 전체 하루 300회(자동 실행 포함), 방문자당 시간당 10회, 타입과 리전 단위 12시간 캐시다. 설계는 하루 100회, 사용자당 시간당 10회, 관심 목록 실행 하루 60회였다. 한도는 비용 상한이 아니라 공개 사이트의 남용 방지 장치이고 모두 설정값이다. 한도에 도달하면 저장된 결과만 반환하고 사유를 표시한다.
9. `POST /api/forecast/explain`은 SSE가 아니라 JSON 응답 하나다. 요청할 때 하는 일이 Sonnet 호출 하나라서 진행 단계가 없다. Task 5의 측정에서 가장 낮은 `effort`의 최대 지연이 30초를 넘으면 멈추고 SSE 안을 보고한다.
10. 숫자 예측과 오차 집계는 DynamoDB가 아니라 S3 객체에 둔다. 한 시간마다 시계열 1만~1만 7천 개(추정)의 예측이 생기므로 리전별 객체 하나가 항목 수천 개보다 읽기 쉽고 API가 기존 객체 캐시로 읽는다. 설명과 한도는 설계대로 DynamoDB에 두고 TTL은 90일이다.
11. 방향(상승, 유지, 하락)은 Sonnet이 아니라 코드가 P50과 현재 값으로 계산한다. Sonnet의 출력에는 숫자 필드가 없다. Sonnet의 입력은 원시 14일 값이 아니라 코드가 계산한 통계, Chronos-3의 분위수, 점수 예측, 중단 빈도 구간이고 목표는 3,000 토큰 이하다(설계는 10,000 토큰).
12. 첫 실행이 가격의 백테스트(마지막 7일을 떼어 둔 예측)를 함께 해서 화면이 첫날부터 가격의 오차 비교를 표시한다. 설계는 첫날에 "평가할 예측이 아직 없음"을 표시한다. 점수는 이력이 짧아 백테스트를 하지 않고 매일의 평가로 표본을 쌓는다.
13. Sonnet 5.5가 응답을 거부하면(`stop_reason: "refusal"`) 다른 모델로 넘기지 않고 실패로 기록한다. 사용자가 모델을 정했고 두 역할의 Bedrock 권한이 Sonnet 5.5뿐이다.

**설계가 정하지 않아 이 계획이 정한 것.**

- 방문자 통과권. 쿠키의 Path를 넓히지 않고 `POST /api/presence/pass`가 10분짜리 서명 값을 반환하고 `POST /api/forecast/explain`이 헤더 `x-visitor-pass`로 받는다. 계획 4의 채팅 한도도 같은 인터페이스(Task 8의 `createVisitorPass`, `POST /api/presence/pass`, 헤더 `x-visitor-pass`)를 쓴다. 먼저 실행하는 계획이 만들고 나중 계획은 있는 것을 그대로 쓴다.
- 격자. 1시간 간격이고 격자의 값은 그 시각에 유효한 값(직전 변경 값)이다. 컨텍스트는 최대 2,160 스텝(90일), 예측은 168 스텝, 분위수는 0.1, 0.5, 0.9다. 첫 값 이전의 스텝은 빼고 스텝이 5개 미만인 시계열은 서빙 서버에 보내지 않는다. `NaN`을 보내지 않는다. 지금 스냅샷에 Spot 가격이 있는 AZ만 예측한다.
- 저장하는 경로. 스텝 6, 12, 24, 48, 72, 96, 120, 144, 168의 세 분위수를 저장한다. 24와 168이 두 시점의 예측이고 나머지는 차트의 경로다.
- 값의 범위. 가격은 0 미만을 0으로, On-Demand 가격이 있으면 그 값 초과를 그 값으로 자른다. 점수는 1~10으로 자르고 화면은 중앙값을 정수로 반올림해 범위와 함께 표시한다. 자르기 전의 값은 저장하지 않는다.
- 방향의 기준. 가격은 P50이 현재 가격보다 2% 이상 높으면 상승, 2% 이상 낮으면 하락이다. 점수는 반올림한 P50이 현재 점수보다 1 이상 높거나 낮을 때다.
- 오차의 정의. 실제 값은 목표 시각에 유효한 값이다. 표본 하나는 시계열 하나의 시점 하나다. Chronos-3 P50, 직전 값, 7일 평균의 절대 백분율 오차 평균과 P10~P90 범위 적중률(기대값 80%)을 가격과 점수에 같은 방식으로 표시한다. 평가 표본은 하루 한 번 남기는 이력에서 만든다. 타입과 리전 쌍의 표본이 20개 미만이면 GPU 전체 또는 일반 전체의 값을 표시하고 그 사실을 적는다.
- Sonnet 설명의 평가. 하루 목록 8쌍만 평가한다. 권고 AZ의 실제 가격이 그 시점의 최저가에서 0.5% 이내이면 적중이다. "그때 가장 싸던 AZ를 그대로 선택"한 경우의 적중률을 기준으로 함께 표시한다. 신뢰 수준은 평가하지 않는다.
- 하루 목록 8쌍. `g6e.xlarge`와 `m7g.large`(us-east-1), `g6.xlarge`와 `c7i.xlarge`(us-west-2), `g5.xlarge`와 `m7i.large`(ap-northeast-1), `g6.xlarge`와 `g6e.xlarge`(ap-northeast-2). 리전마다 2쌍, GPU 5쌍과 일반 3쌍이다. GPU는 세 계열(L4, L40S, A10G)의 가장 작은 크기, 일반은 arm64와 x86을 섞었고 홈 리전은 GPU 2쌍이다. 8쌍 모두 AZ가 2개 이상이다(`describe-instance-type-offerings`, 2026-12-21). 목록의 목적은 권고 평가 표본을 매일 쌓고 이 타입의 카드를 설명과 함께 표시하는 것이다.
- 설명 문장에는 숫자를 쓰지 않는다(AZ 이름, "24시간", "7일", "90일" 제외). 숫자는 화면이 Chronos-3의 값을 옆에 표시한다. 규칙을 어긴 응답은 저장하지 않는다.
- 모델 크기. base로 시작하고 Task 7의 백테스트에서 large의 P50 오차가 두 시점 모두 base보다 상대값으로 10% 이상 낮고 한 시간 안에 전체 실행이 끝날 때만 large로 바꾼다.
- 한 시간 안에 끝나지 않을 때. 전체 실행이 40분을 넘으면 GPU 타입과 점수와 하루 목록은 매시간, 나머지 일반 타입은 이름 해시로 6개 묶음으로 나눠 한 시간에 한 묶음씩 갱신한다(일반 타입은 6시간마다). 그래도 40분을 넘으면 멈추고 보고한다. 두 번째 서빙 Pod는 GPU 노드 1대(월 약 746 USD)와 공용 GPU 한도 하나를 더 쓰므로 사용자가 정한다.
- 예측 객체는 리전 하나의 가격과 점수를 함께 담고 그 리전의 모든 요청이 성공했을 때만 쓴다. 실패한 리전은 이전 객체가 남고 화면이 예측 시각을 표시한다. 예측 시각이 3시간보다 오래되면 "오래됨"을 표시한다.
- 가격 이력은 매시간 DynamoDB에서 다시 읽는다. 읽기 비용은 월 5~15 USD로 추정하고 Task 7이 측정한다. 리전별 캐시 객체로 줄이는 방법은 측정값이 크면 따로 제안한다.
- S3의 하루 이력과 오차 객체는 만료 규칙 없이 쌓인다(하루 약 1 MB 추정). 데이터 버킷은 core 스택의 리소스이고 이 계획은 core 스택을 바꾸지 않으므로 만료 규칙을 넣지 않았다.
- 설명의 12시간 캐시는 설명을 만든 시각 기준이다. 카드는 설명이 읽은 예측의 시각을 함께 표시한다.

**실행 위치에서 정한 것(EKS 직접 서빙).** 앞의 8개는 주 세션이 정했고 그 뒤는 이 계획이 더 정했다. 틀렸을 때의 비용이 있는 항목에는 그 비용을 적는다.

1. 서빙 형태. 네임스페이스 `spot-monitor`의 Deployment `spot-monitor-chronos`(replicas 1, 상시, `Recreate`)와 ClusterIP Service(8080)다. PodDisruptionBudget과 `karpenter.sh/do-not-disrupt`는 두지 않는다. 공용 NodePool의 노드 교체를 막지 않기 위해서다. 비용: 노드가 교체될 때마다 서빙이 몇 분 멈추고 그 시각의 실행 하나가 늦거나 실패한다.
2. 배치. nodeSelector `node-pool: gpu`와 `karpenter.sh/capacity-type: on-demand`, taint 허용, `nvidia.com/gpu: 1`, nodeAffinity로 계열 g6 또는 g5와 크기 xlarge 또는 2xlarge다. 공용 GPU 한도 4개 중 1개를 쓴다. 비용: 다른 실습이 한도를 채우면 Pod가 Pending이고 예측이 멈춘다. Karpenter가 `g6.xlarge` 대신 다른 타입을 선택하면 시간당 최대 1.4903 USD다.
3. 서버. Python HTTP 서버가 `GET /healthz`, `GET /readyz`(모델을 읽은 뒤 200), `POST /predict`를 제공하고 요청 한도를 직접 검사한다. TypeScript 쪽은 전송 방법만 HTTP로 바뀐다. 비용: 두 언어의 테스트와 두 번째 이미지를 유지한다.
4. 모델. Hugging Face에서 토큰 없이 한 번 받아 리비전을 고정한 S3 사본을 만들고 Pod는 시작할 때 S3에서만 읽는다(`HF_HUB_OFFLINE=1`). Pod에는 그 접두어의 읽기 전용 역할을 Pod Identity로 연결한다. 비용: 새 리비전을 쓰려면 사본을 다시 만들어야 한다.
5. 빌드. 스택 `spot-monitor-forecast`의 CodeBuild 프로젝트(amd64, VPC 밖)가 이미지 빌드와 모델 사본 만들기를 둘 다 한다. 큰 다운로드가 NAT를 거치지 않는다. 비용: 빌드 한 번에 10~20분(추정)과 0.2~0.4 USD가 든다.
6. 스크립트. `deploy.sh forecast`(스택, 필요할 때 빌드와 모델 사본, 매니페스트, 준비 대기), `deploy.sh forecast --off`(replicas 0. 노드는 약 10분 뒤 없어진다), `pause.sh on|off`가 Deployment를 0과 1로 조정, `cleanup.sh`가 새 스택과 이미지와 모델 객체를 정리, `deploy.sh status`가 서빙 Pod와 노드 타입을 출력한다.
7. 측정. Task 1B가 노드 생성부터 준비까지의 시간, 이미지 크기, 요청 하나의 지연, GPU 메모리를 측정한다. Task 7의 base와 large 비교는 S3 사본과 환경 변수 변경으로 한다.
8. 상시 실행. 비용: 노드와 볼륨이 730시간에 약 746 USD다. 매시간 실행할 때만 Pod를 만드는 방식(주 세션 추정 월 약 300 USD, 측정 전)보다 비싸다.

- 모델 버킷. core 버킷의 접두어가 아니라 forecast 스택의 새 버킷을 쓴다. `infra/core.yaml`이 바뀌지 않아 `deploy.sh core`가 필요 없고 서빙 Pod의 역할이 데이터 객체를 읽지 못하며 GB 단위의 모델 파일이 데이터와 섞이지 않는다. 버킷 이름은 CloudFormation이 `spot-monitor-forecast-`로 시작하게 만들어 `cleanup.sh`의 이름 검사를 통과한다. 비용: `cleanup.sh`가 버킷 하나를 더 비운다.
- HTTP 서버는 표준 라이브러리(`http.server.ThreadingHTTPServer`)만 쓴다. 서버 코드는 Python 3.9에서도 실행되는 문법으로 쓰고 `torch`, `pandas`, `chronos`는 `load_pipeline` 안에서만 가져온다. 테스트는 가짜 파이프라인을 주입해 `python3 -m unittest`로 dev box에서 실행하고 `npm test`의 마지막에 추가한다. uv와 가상 환경을 쓰지 않는다. CodeBuild가 같은 테스트를 이미지 안(Python 3.12)에서 한 번 더 실행한다. 비용: 표준 라이브러리 서버가 부족하면(큰 본문, 시간 제한) 프레임워크로 바꿔야 하고 그때는 `npm run check`가 `uv run`으로 Python과 패키지를 받아야 한다.
- 요청과 응답의 계약. 요청은 `{"inputs":[{"target":[...],"item_id":"...","start":"..."}],"parameters":{"prediction_length":168,"freq":"1h","quantile_levels":[0.1,0.5,0.9],"batch_size":256}}`, 응답은 `{"model":"...","predictions":[{"item_id":"...","quantiles":{"0.1":[...],"0.5":[...],"0.9":[...]}}]}`다. 오류는 `{"error":{"code":"...","message":"...","item_id":"..."}}`이고 400 `invalid`, 413 `too-large`(GPU 메모리 부족 포함), 503 `not-ready`, 500 `failed`다. 계약 파일 `serving/chronos/contract/*.json`을 두 언어의 테스트가 함께 읽는다. 비용: 계약을 바꾸면 두 쪽을 함께 고쳐야 한다.
- 서버의 한도. 요청 하나에 시계열 1,024개, 시계열 하나에 5~2,160 스텝, `prediction_length` 1~168, 분위수 9개 이하, 본문 32 MB다. 값은 모두 유한한 숫자여야 한다. 한도를 넘는 요청은 모델에 보내지 않고 거부한다.
- 모델 표시. `ForecastSummary.model`은 서버가 `/readyz`와 응답으로 알려 주는 값이다(`chronos-3-base@b65dbfd2`처럼 이름과 리비전 앞 8자). 엔진의 `start()`가 이 값을 읽고 CronJob에는 모델 환경 변수가 없다. 비용: 엔진 인터페이스에 메서드가 하나 는다.
- 준비 대기. `forecast` 작업은 시작할 때 `/readyz`가 200이 될 때까지 10초 간격으로 최대 10분을 기다린다. 노드 교체 한 번이 이 시간 안에 끝난다고 추정했고 Task 1B가 측정한다. 비용: 서빙이 없을 때 실행 하나가 10분 더 걸린다.
- NetworkPolicy `spot-monitor-chronos`. 서빙 Pod의 8080 포트는 같은 네임스페이스의 라벨 `app.kubernetes.io/name: spot-monitor-forecast`인 Pod만 받는다. 비용: kubelet의 probe나 `kubectl port-forward`가 막히면(Task 1B가 확인한다) 정책을 빼고 보고한다.
- Pod 크기. 요청은 CPU 1과 메모리 6Gi, 한도는 메모리 12Gi와 GPU 1이다. 비용: 작으면 메모리 부족으로 다시 시작하고 크면 Karpenter가 2xlarge를 선택한다.
- 이미지. base는 digest로 고정한 `public.ecr.aws/docker/library/python:3.12-slim`이고 PyPI의 `torch` 휠(CUDA 라이브러리 포함)을 설치한다. 저장소 `spot-monitor-chronos`는 태그를 덮어쓰지 못하고 태그는 `serving/chronos` 내용의 해시 12자다. AWS Deep Learning Containers 이미지는 URI에 계정 번호가 있어 쓰지 않는다. 비용: 이미지가 크다(6~9 GB 추정).
- 모델 사본. 경로는 `models/<이름>/<리비전>/`이고 `config.json`과 `model.safetensors`만 복사한다. 복사가 끝나면 빈 객체 `_COMPLETE`를 쓰고 `deploy.sh`와 서버가 이 객체로 사본이 완전한지 확인한다. 모델 이름과 리비전은 `serving/chronos/models.json`에 둔다.
- dev box의 측정은 `kubectl port-forward`(로컬 포트 18080)로 서빙 서버를 호출한다. 비용: 지연이 클러스터 안보다 길게 측정될 수 있어 Task 12의 첫 Job 로그로 다시 확인한다.
- `deploy.sh forecast --off`는 스택을 그대로 두고 Deployment만 0개로 줄인다. 남는 것은 이미지와 모델 사본의 저장 요금이다(월 1 USD 미만 추정). `deploy.sh manifests`는 `infra/k8s/chronos.yaml`을 다루지 않는다.

**범위 밖.** Chronos-3의 공변량, 시계열을 묶어 함께 학습하는 옵션(`cross_learning`), 텍스트 조정(steering), 현황 표와 조건 검색에 예측 컬럼 추가, 서버에 저장하는 관심 목록, 알림, 챗봇 도구(계획 4. 이 계획은 `readForecast`만 제공한다), 예측 객체의 만료 규칙, 두 번째 서빙 Pod, 실행할 때만 Pod를 만드는 방식, Spot 노드, 공용 NodePool과 NodeClass의 변경.

**비용 추정.** GPU 노드는 `g6.xlarge` 시간당 0.9896 USD, 730시간에 약 722 USD다. 노드의 루트 볼륨(gp3 200 GiB, 250 MiB/s)이 월 약 24 USD라서 합계는 시간당 약 1.02 USD, 730시간에 약 746 USD다. Karpenter가 다른 타입을 선택하면 `g6.2xlarge` 1.2021 USD/h(약 878 USD), `g5.xlarge` 1.2370 USD/h(약 903 USD), `g5.2xlarge` 1.4903 USD/h(약 1,088 USD)다. `scripts/deploy.sh forecast --off`로 Pod를 0개로 줄이면 약 10분 뒤 노드가 없어지고 이 요금이 멈춘다.

그 밖에 CodeBuild(분당 0.02 USD, 빌드 한 번에 10~20분 추정), ECR의 이미지와 S3의 모델 사본(합계 월 1 USD 미만 추정. 두 단가는 조회하지 않았다)이 든다. 이미지 pull과 모델 읽기는 VPC 엔드포인트를 지나므로 NAT 요금이 없다.

Sonnet 설명 한 번은 입력 2,500 토큰과 출력 2,000 토큰(추론 포함)으로 가정하면 약 0.025 USD다. 하루 목록 8쌍은 하루 0.2 USD, 월 약 6 USD다. 한도 300회를 매일 전부 쓰면 하루 7.5 USD, 월 약 225 USD다. 이 값은 Anthropic 정가(입력 2 USD, 출력 10 USD per MTok) 기준 추정이고 Bedrock 단가는 조회하지 않았다.

Task 5가 측정한 토큰 수로 다시 계산한다. DynamoDB 읽기와 S3는 월 5~15 USD로 추정한다.

**사용자에게 물을 것.** 이 계획의 승인과 함께 답이 필요하다.

1. 상시 실행(730시간에 약 746 USD)과 매시간 실행할 때만 Pod를 만드는 방식(주 세션 추정 월 약 300 USD, 측정 전) 가운데 무엇을 쓸지. 뒤의 방식은 실행마다 노드 생성과 이미지 pull과 모델 읽기 시간이 더 들고 한 시간 주기 안에 끝나는지는 Task 1B의 측정이 있어야 판단한다. 이 계획은 상시 실행으로 썼다.
2. 공용 GPU 한도 4개 중 1개를 이 서빙이 계속 써도 되는지. 다른 실습이 GPU 4개를 쓰는 동안에는 서빙 Pod가 Pending이고 예측이 멈춘다. 한도를 올리는 것은 공용 NodePool 변경이라 이 계획에 없다.
3. "비용 제한을 풉니다"가 이 프로젝트 전체에 적용되는지.
4. 하루 목록 8쌍과 한도 값(하루 300회, 방문자당 시간당 10회, 캐시 12시간)이 맞는지.

## Global Constraints

- 계획 1, 1b, 1c, 1d, 2의 Global Constraints가 그대로 적용된다(리전 코드는 `regions.json`에서만, 클러스터는 네임스페이스 `spot-monitor` 안에서 추가만, 모든 kubectl 명령에 `--context icn-eks-01`, 식별자는 저장소에 넣지 않는다, 차트는 ztd-charts만, 값 없음은 `-`와 사유, 코드 상자는 `CodeWindow`). 월 100 USD 비용 상한은 적용하지 않는다. 비용은 위의 추정으로 대신한다.
- UI: 중립 바탕과 단일 강조색, 표의 행 높이 36px, 알약 배지와 측면 강조 막대와 그라데이션과 이모지 없음. 예측 숫자, 범위, 방향, 설명, 권고 AZ에는 항상 "추정"을 붙인다. "보장", "확실", "반드시" 같은 말을 쓰지 않는다.
- 데이터 단위는 기존 화면과 같다. 가격과 가격 예측은 AZ별, 중단 빈도와 placement score와 점수 예측은 리전 단위다. 권고 AZ는 가격 기준이고 화면이 그 사실을 적는다.
- 승인 범위는 묶음 하나다: `scripts/deploy.sh forecast`(새 스택 `spot-monitor-forecast`, CodeBuild의 이미지 빌드와 모델 사본, 네임스페이스 `spot-monitor`의 ServiceAccount와 Deployment와 Service와 NetworkPolicy, Karpenter가 만드는 GPU 노드 1대. 노드가 있는 동안 시간당 약 1.02 USD), Task 1B의 `kubectl port-forward`와 API Pod 안에서 하는 연결 확인 한 번, Task 7의 모델 교체 한 번과 되돌리기(large 모델 사본 포함), Task 5의 Bedrock 호출 30회 이하, `scripts/deploy.sh image`, `scripts/deploy.sh manifests`(CronJob `spot-monitor-forecast` 추가), 그 CronJob의 첫 실행 Job 하나의 생성과 삭제. `deploy.sh core`, `deploy.sh edge`, 다른 AWS 리소스, 두 번째 서빙 Pod는 하지 않는다. GPU 노드 요금은 Task 1B의 배포부터 든다. 작업을 하루 넘게 멈출 때는 `scripts/deploy.sh forecast --off`를 실행한다.
- 공용 NodePool `gpu`, NodeClass `accelerator`, `nvidia-device-plugin`과 다른 add-on은 바꾸지 않는다. 서빙 Pod에 PodDisruptionBudget과 `karpenter.sh/do-not-disrupt`를 넣지 않는다.
- 서빙 이미지의 URI와 모델 버킷 이름에는 계정 번호가 있다. 저장소에 쓰지 않고 `deploy.sh forecast`가 배포할 때 스택 출력으로 조합한다. Hugging Face는 CodeBuild가 토큰 없이 한 번 읽고 실행 중인 Pod는 호출하지 않는다. `scripts/check-identifiers.sh`가 통과해야 한다.
- 커밋하지 않는다(사용자가 요청할 때만). ledger는 `.superpowers/sdd/2026-12-21-spot-monitor-plan-3-forecast/progress.md`에 직접 쓰고 리뷰 범위는 `git diff HEAD`와 새 파일이다.
- 모든 변경은 실패하는 테스트를 먼저 쓰고 실패를 확인한 뒤 구현한다. 각 Task는 `npm run check` 종료 코드 0으로 끝낸다. Task 9부터는 `npm run e2e`도 통과해야 한다. 실제 서비스를 호출하는 측정 Step(Task 1B, 5, 7)은 예외이고 결과를 ledger에 적는다. 서빙 서버의 테스트는 `python3 -m unittest`이고 `npm test`가 함께 실행한다.
- 문구는 `packages/shared/src/i18n/{ko,en}.ts`에 같은 키로 넣고 키 접두어는 `forecast.`다(`nav.forecast` 하나만 예외). 화면 문구는 "추정", "선택", "계열"을 쓴다.
- Sonnet 호출: 모델 `global.anthropic.claude-sonnet-5-5`, `messages.parse`와 `zodOutputFormat`, `output_config.effort`는 Task 5가 정한 값, `max_tokens` 4000. `thinking`, `tool_choice`, `temperature`, `top_p`, `top_k`는 요청에 넣지 않는다. 다른 모델을 호출하지 않는다. 테스트와 개발 서버와 e2e는 Bedrock과 서빙 서버를 호출하지 않는다.
- 숫자: 서빙 요청 하나에 시계열 256개(Task 1B가 조정), 요청 제한 시간 120초, 요청 실패 재시도 3번(1초, 4초, 16초), 준비 대기 최대 10분, 한도 하루 300회와 방문자당 시간당 10회와 캐시 12시간(환경 변수 `FORECAST_PER_DAY`, `FORECAST_PER_VISITOR_HOUR`, `FORECAST_CACHE_HOURS`), 통과권 10분, 설명 호출 제한 시간 40초와 재시도 없음, 하루 목록 8쌍 이하, 이력이 14일 미만이면 "참고용", 예측이 3시간보다 오래되면 "오래됨", 화면의 카드 12개씩, 차트의 과거 14일, 요약 120자와 근거 400자 이하, CronJob `25 * * * *`와 제한 시간 3,300초.

## Review Focus

1. 서빙 Pod가 응답하지 않는 경우: `--off`나 pause로 0개인 때, 공용 GPU 한도(4)가 차서 Pending인 때, 노드 교체(720시간 만료, drift)나 이미지 pull이나 모델 읽기로 준비되지 않은 몇 분, 실행 도중에 Pod가 없어진 때. 작업은 시작할 때 최대 10분을 기다리고 요청마다 세 번 다시 보낸 뒤 실패로 끝나며 수집 상태에 오류가 보인다. 쓰지 못한 리전의 이전 예측 객체는 그대로 남고 화면이 예측 시각과 "오래됨"을 표시한다. 노드 교체를 막는 설정(PodDisruptionBudget, `do-not-disrupt`)이 매니페스트에 없다. (Task 1B, 3, 6, 10)
2. 관측이 5개 미만인 시계열, 90일 동안 값이 변하지 않은 평평한 시계열, 하루 미만의 점수 이력, 응답의 `NaN`과 음수와 On-Demand 가격 초과 값: 5개 미만은 보내지 않고 "이력이 짧아 예측 없음"을 문장으로 표시한다. 평평한 시계열의 통계는 0으로 나누지 않는다. 범위를 벗어난 값은 자르고 유효하지 않은 값은 그 시계열만 뺀다. 서버가 묶음 하나를 거부하면(400, 413) 묶음을 반으로 나눠 다시 보내고 시계열 하나까지 줄여도 실패하면 그 시계열만 뺀다. 예측 객체와 화면에 `NaN`이 없다. (Task 1A, 2, 3, 6, 10)
3. Sonnet 응답의 거부, 파싱 실패, 없는 AZ 권고, 숫자가 든 문장, 길이 초과, 40초 초과: 아무것도 설명으로 저장하지 않고 화면은 숫자만 표시한다. API Pod 2개와 CronJob이 동시에 예약해도 하루 호출 수가 한도를 넘지 않고 카운터가 음수가 되지 않는다. 같은 쌍의 동시 요청은 호출 하나를 함께 기다린다. (Task 5, 8)
4. 잘못된 요청: 없는 타입이나 리전, 그 리전이 제공하지 않는 타입, 예측이 없는 쌍, 통과권이 없거나 만료되었거나 위조된 요청, 다른 사이트의 POST, 큰 본문. Sonnet을 호출하지 않고 한도를 차감하지 않는다. API의 어떤 경로도 서빙 서버를 호출하지 않고 NetworkPolicy가 `forecast` 작업이 아닌 Pod의 연결을 막는다. 서빙 서버는 한도를 넘는 요청(시계열 수, 길이, 본문 크기)을 모델에 보내기 전에 거부하고 실행 중에 Hugging Face를 호출하지 않는다. (Task 1A, 1B, 8)
5. 오차 평가: 목표 시각이 아직 오지 않은 예측, 실제 값이 없는 시계열, 같은 날 여러 번 실행, 하루를 건너뛴 경우, 백테스트 격자에 기준 시점 이후의 값이 들어가는 경우. 표본을 두 번 세지 않고 미래 값을 쓰지 않는다. (Task 4, 6)

## 공유 파일

다른 계획(계획 4, 차트 보강)도 고치는 파일이다. 이 계획은 추가만 하고 기존 줄의 동작을 바꾸지 않는다.

- `packages/shared/src/i18n/ko.ts`, `en.ts`: `forecast.*` 키와 `nav.forecast`.
- `packages/shared/src/index.ts`, `api.ts`: `forecast.js` 내보내기, `StatusResponse.forecast`.
- `packages/store/src/keys.ts`: `F#` 접두어와 `forecast/` 객체 키.
- `packages/api/src/app.ts`, `config.ts`, `routes/presence.ts`, `data/objectCache.ts`, `data/status.ts`: 라우트 등록, `FORECAST_*` 설정, `POST /api/presence/pass`, 캐시 키, `forecast` 작업의 예상 간격.
- `packages/collector/src/cli.ts`, `runJob.ts`, `deps.ts`, `testing/fakes.ts`: `forecast` 작업, `Deps.engine`, `Deps.explainer`.
- `packages/web/src/App.tsx`, `components/TopBar.tsx`, `app/api.ts`, `views/type/TypeView.tsx`, `views/collect/CollectView.tsx`: 라우트, 메뉴, `postJson`, 예측 링크, 작업 이름과 호출 수.
- `packages/web/src/pwa/swConfig.test.ts`: `/api/forecast/explain`과 `/api/presence/pass`가 규칙에 맞지 않는다는 단언만 추가한다(`swConfig.ts`는 바꾸지 않는다. `/api/forecast`는 이미 단언이 있다).
- `infra/k8s/cronjobs.yaml`, `scripts/deploy.sh`, `deploy.test.sh`, `cleanup.sh`, `pause.sh`, `infra.test.mjs`, `verify-lib.mjs`, `verify-live.mjs`, `make-dev-data.mjs`. `infra/core.yaml`은 바꾸지 않는다.
- `tsconfig.json`, `vitest.config.ts`, `Dockerfile`, `package-lock.json`, `packages/api/package.json`, `packages/collector/package.json`: 새 패키지 `packages/forecast`의 연결.
- `package.json`(`test` 스크립트에 서빙 서버 테스트 추가), `.dockerignore`(`serving` 추가. 앱 이미지의 태그가 바뀐다).

---

### Task 1A: Chronos 서빙 서버

**Files:** Create `serving/chronos/server.py`, `validate.py`, `pipeline.py`, `model_store.py`, `models.json`, `contract/predict-request.json`, `contract/predict-response.json`, `tests/__init__.py`, `tests/test_validate.py`, `tests/test_server.py`, `tests/test_model_store.py`, `tests/test_contract.py`. Modify `package.json`(`test` 스크립트), `.dockerignore`.

**Interfaces (Produces):**
- `models.json`: `{ "base": { "name": "chronos-3-base", "repo": "amazon/chronos-3-base", "revision": "b65dbfd2bd25406babf520e5da5a13a5e94beca2" }, "large": { "name": "chronos-3-large", "repo": "amazon/chronos-3-large", "revision": "712f5c0eb6bb6a182ae2a6e2c74a13f5e9698b66" } }`. 모델 표시는 `<name>@<revision 앞 8자>`다.
- `validate.py`: `LIMITS = {"series": 1024, "min_steps": 5, "max_steps": 2160, "prediction_length": 168, "quantiles": 9, "body_bytes": 33554432}`, `class RequestError(Exception)`(`status`, `code`, `message`, `item_id`), `parse_request(raw: bytes) -> PredictRequest`(`item_ids`, `contexts`, `prediction_length`, `quantile_levels`, `batch_size`)
- `pipeline.py`: `predict(contexts, prediction_length, quantile_levels, batch_size) -> list`(시계열, 분위수, 스텝 순서의 숫자)와 `stats() -> dict`를 가진 객체가 파이프라인이다. `load_pipeline(model_dir: str, device: str)`은 `Chronos3Pipeline.from_pretrained(model_dir, device_map=device)`와 `predict_df`를 감싼 객체를 반환하고 `torch`, `pandas`, `chronos`를 이 함수 안에서만 가져온다. `class OutOfMemory(Exception)`
- `model_store.py`: `fetch_model(s3, bucket: str, prefix: str, dest: str) -> list`(`_COMPLETE`가 없으면 `RuntimeError`. `config.json`과 `model.safetensors`를 `dest`에 쓴다)
- `server.py`: `class App`(`__init__(self, loader, label)`, `start_loading()`(백그라운드 스레드), `handle(method, path, body) -> (status, payload)`), `make_server(app, port) -> ThreadingHTTPServer`, `main()`(환경 변수 `MODEL_BUCKET`, `MODEL_PREFIX`, `MODEL_LABEL`, `MODEL_DIR` 기본 `/models`, `PORT` 기본 8080, `DEVICE` 기본 `cuda`. `boto3`는 여기서만 가져온다)
- HTTP: `GET /healthz`는 모델을 읽는 중에도 200 `{"ok": true}`. `GET /readyz`는 200 `{"model": <표시>, "device": ..., "gpu": {"name", "memory_total_mb", "memory_peak_mb"}}` 또는 503 `not-ready`(읽기에 실패했으면 `message`에 사유). `POST /predict`는 "실행 위치에서 정한 것"의 계약이다.
- `npm test`의 끝에 `python3 -m unittest discover -s serving/chronos/tests -t serving/chronos`

- [ ] 테스트(`test_validate.py`): 계약 파일의 요청이 통과한다. 시계열 1,025개와 2,161 스텝과 32 MB를 넘는 본문(파싱 전에 검사)은 413 `too-large`다. 값이 4개인 시계열은 400 `invalid`이고 `item_id`가 오류에 있다. `NaN`, `Infinity`, 문자열, null인 값, `prediction_length` 0과 169, 분위수 0과 1과 1.5, 분위수 10개, 같은 `item_id` 두 번, 빈 `inputs`, JSON이 아닌 본문은 400이다.
- [ ] 테스트(`test_server.py`, 가짜 파이프라인): 읽기 전에는 `/healthz` 200, `/readyz` 503, `/predict` 503 `not-ready`다. 읽은 뒤 `/readyz`는 200이고 `model`이 표시와 같다. 계약 파일의 요청에 대한 응답이 계약 파일의 응답과 같다(가짜 파이프라인은 마지막 값의 0.95배, 1배, 1.08배를 모든 스텝에 반환한다. Task 3의 `fakeEngine`과 같은 규칙이다). 잘못된 요청은 파이프라인을 호출하지 않는다. 파이프라인의 `OutOfMemory`는 413 `too-large`, 다른 예외는 500 `failed`이고 응답에 스택 추적이 없다. 한 시계열의 결과에 유한하지 않은 값이 있으면 그 시계열만 `predictions`에서 빠진다. 로더가 실패하면 프로세스는 살아 있고 `/readyz`가 503과 사유를 반환한다. 없는 경로는 404, `GET /predict`는 405다. 동시에 온 `/predict` 2개의 파이프라인 호출이 겹치지 않는다. `make_server`를 포트 0으로 열어 `urllib`로 보낸 요청 하나가 통과한다.
- [ ] 테스트(`test_model_store.py`, 가짜 S3 클라이언트): 파일 2개를 `dest`에 쓴다. `_COMPLETE`가 없으면 오류이고 아무것도 쓰지 않는다. 접두어 밖의 키와 `..`가 든 키는 받지 않는다.
- [ ] 테스트(`test_contract.py`): 계약 응답에 요청의 `item_id`마다 예측이 있고 분위수 3개의 길이가 168이다. `server`, `validate`, `model_store`를 가져와도 `sys.modules`에 `torch`, `pandas`, `chronos`, `boto3`가 없다. `models.json`의 두 리비전이 40자 16진수다.
- [ ] RED 확인 후 구현. 위 `python3 -m unittest` 명령과 `npm run check` 통과(dev box의 Python 3.9.25).

### Task 1B: 예측 스택, 이미지 빌드, 모델 사본, 서빙 배포, 첫 호출 측정

**Files:** Create `infra/forecast.yaml`, `infra/k8s/chronos.yaml`, `serving/chronos/Dockerfile`, `requirements.txt`, `buildspec.yml`, `scripts/chronos-check.mjs`. Modify `scripts/deploy.sh`, `deploy.test.sh`, `cleanup.sh`, `pause.sh`, `infra.test.mjs`.

**Interfaces (Produces):**
- 스택 `spot-monitor-forecast`, 매개변수 `ClusterName`. 리소스: ECR 저장소 `spot-monitor-chronos`(태그 덮어쓰기 금지, `EmptyOnDelete: true`), 모델 버킷(비공개, 암호화, TLS만), CodeBuild 프로젝트 `spot-monitor-chronos-build`(Linux amd64 컨테이너, `BUILD_GENERAL1_LARGE`, privileged, VPC 설정 없음, 소스는 S3)와 그 역할과 로그 그룹(보존 14일), 서빙 역할, `AWS::EKS::PodIdentityAssociation`(네임스페이스 `spot-monitor`, ServiceAccount `spot-monitor-chronos`). 출력 `ChronosRepositoryUri`, `ModelBucketName`, `BuildProjectName`. 모든 리소스에 태그 `Project=spot-monitor`.
- `buildspec.yml`: `BUILD_MODE=image`이면 이미지를 만들고 이미지 안에서 Task 1A의 테스트를 실행한 뒤 태그 `IMAGE_TAG`로 push한다. `BUILD_MODE=model`이면 `MODEL_REPO`의 `MODEL_REVISION`에서 `config.json`과 `model.safetensors`를 받아 `models/<MODEL_NAME>/<MODEL_REVISION>/`에 올리고 `_COMPLETE`를 쓴다. `HF_TOKEN`을 설정하지 않는다.
- `infra/k8s/chronos.yaml`: ServiceAccount, Deployment, Service, NetworkPolicy(이름은 모두 `spot-monitor-chronos`). 변수 `${CHRONOS_IMAGE}`, `${MODEL_BUCKET}`, `${MODEL_PREFIX}`, `${MODEL_LABEL}`, `${CHRONOS_REPLICAS}`. `deploy.sh manifests`의 파일 목록에는 넣지 않는다.
- `scripts/deploy.sh forecast [--off] [--model base|large] [--dry-run]`, 상수 `FORECAST_STACK`, `CHRONOS_NAME`, 함수 `chronos_tag`(`serving/chronos` 파일의 해시 12자). `--model`이 없으면 실행 중인 Deployment의 주석 `spot-monitor/model`을, 그것도 없으면 `base`를 쓴다. pause가 켜져 있으면 0개로 적용한다. `--off`는 Deployment를 0개로 줄이기만 한다. `status`가 예측 스택, 서빙 Pod의 준비 수, 모델 표시, 노드의 인스턴스 타입을 함께 출력한다.
- `scripts/pause.sh on`은 CronJob을 멈춘 뒤 Deployment를 0개로, `off`는 1개로 조정한 뒤 CronJob을 재개한다. `scripts/cleanup.sh all`은 네임스페이스 다음에 모델 버킷을 비우고 이 스택을 삭제한 뒤 core로 간다.
- `scripts/chronos-check.mjs --url <주소> --cases shape,short,flat,size,pass`: 측정 스크립트(이미지에 넣지 않는다).

- [ ] 테스트(`infra.test.mjs`, `forecast.yaml`): 저장소는 태그를 덮어쓰지 못하고 `EmptyOnDelete`가 true다. 버킷은 공개 차단, 암호화, TLS만 허용하는 정책, 미완료 업로드 정리 규칙이 있고 이름을 지정하지 않는다. CodeBuild 프로젝트에 `VpcConfig`가 없고 환경은 `LINUX_CONTAINER`, `BUILD_GENERAL1_LARGE`, `PrivilegedMode` true다. 빌드 역할의 동작은 자기 로그 그룹 쓰기, `build/*` 읽기, `models/*` 쓰기, 버킷 목록, 이 저장소의 push뿐이다. 서빙 역할의 신뢰 정책은 core의 두 역할과 같은 모양이고 동작은 `models/*`의 `s3:GetObject`와 접두어 조건이 있는 `s3:ListBucket`뿐이다. PodIdentityAssociation의 네임스페이스와 ServiceAccount가 위와 같다. 템플릿에 12자리 숫자가 없다. `core.yaml`의 테스트는 그대로 통과한다(collector 역할의 서비스 목록이 바뀌지 않는다).
- [ ] 테스트(`infra.test.mjs`, `chronos.yaml`): 객체는 `ServiceAccount`, `Deployment`, `Service`, `NetworkPolicy` 4개이고 모두 네임스페이스 `spot-monitor`다. Deployment는 replicas가 변수, strategy `Recreate`, nodeSelector `node-pool: gpu`와 `karpenter.sh/capacity-type: on-demand`, `nvidia.com/gpu=true:NoSchedule` 허용, nodeAffinity의 `karpenter.k8s.aws/instance-family`가 `[g6, g5]`이고 `karpenter.k8s.aws/instance-size`가 `[xlarge, 2xlarge]`다. 요청은 CPU 1과 메모리 6Gi, 한도는 메모리 12Gi와 `nvidia.com/gpu: 1`이다. 주입 거부 주석 5개, 비루트 사용자 65532, 읽기 전용 루트, `/tmp`와 `/models`(8Gi 한도)의 `emptyDir`가 있다. 환경 변수는 `MODEL_BUCKET`, `MODEL_PREFIX`, `MODEL_LABEL`, `HF_HUB_OFFLINE=1`, `TRANSFORMERS_OFFLINE=1`, `HOME=/tmp`다. probe는 startup이 `/readyz`(10초 간격, 90번), readiness가 `/readyz`, liveness가 `/healthz`다. Deployment의 주석 `spot-monitor/model`이 `${MODEL_LABEL}`이다. `karpenter.sh/do-not-disrupt`와 PodDisruptionBudget이 없다. Service는 ClusterIP 8080이다. NetworkPolicy는 서빙 Pod의 8080에 라벨 `app.kubernetes.io/name: spot-monitor-forecast`인 Pod만 허용한다. 파일의 변수는 위 5개와 같고 기존 `FILES` 목록의 테스트는 그대로 통과한다.
- [ ] 테스트(`infra.test.mjs`, 이미지와 빌드): `serving/chronos/Dockerfile`의 base는 digest로 고정한 `public.ecr.aws/docker/library/python:3.12-slim`, 사용자는 65532, 포트는 8080이다. `requirements.txt`는 `torch`, `chronos-forecasting`(3.0.0), `boto3`를 `==`로 고정한다(나머지 버전은 구현할 때 PyPI의 최신 안정 버전으로 정한다). `buildspec.yml`에 `HF_TOKEN`이 없고 받는 파일이 2개이며 `_COMPLETE`를 마지막에 쓴다. 세 파일에 12자리 숫자가 없다.
- [ ] 테스트(`deploy.test.sh`, 가짜 `aws`와 `kubectl`): 첫 `forecast`는 change set에 `ClusterName`을 전달하고 태그가 저장소에 없으면 `build/<태그>.zip`을 올려 `BUILD_MODE=image`로 빌드를 시작하고 `_COMPLETE`가 없으면 `models.json`의 값으로 `BUILD_MODE=model` 빌드를 시작한 뒤 replicas 1로 적용하고 `rollout status`를 기다린다. 태그와 `_COMPLETE`가 있으면 빌드가 없다. 빌드가 실패하면 아무것도 적용하지 않고 실패한다. `--model large`의 `MODEL_PREFIX`와 `MODEL_LABEL`은 large의 값이다. `--model` 없이 실행 중인 주석이 large이면 large를 유지한다. `--off`는 `kubectl scale --replicas=0` 하나이고 `aws`를 호출하지 않는다. pause가 켜져 있으면 0개로 적용한다. `--dry-run`은 change set을 삭제하고 빌드가 없으며 `kubectl apply --dry-run=server`다. 네임스페이스 `spot-monitor`가 없으면 아무것도 만들지 않고 `manifests`를 먼저 실행하라고 알린다. 출력에 계정 번호가 없고 모든 `kubectl` 호출에 `--context`가 있다.
- [ ] 테스트(`deploy.test.sh`, 나머지): `cleanup.sh all --yes`의 순서는 edge, 네임스페이스, 모델 버킷 비우기, `spot-monitor-forecast`, core이고 모델 버킷 이름이 `spot-monitor`로 시작하지 않으면 삭제 전에 거부한다. `pause.sh on`은 CronJob 중지 다음에 0개, `off`는 1개 다음에 재개이고 Deployment가 없으면 지금처럼 동작한다. `status`에 예측 스택과 서빙 줄이 있다.
- [ ] RED 확인 후 구현, `npx vitest run scripts`와 `bash scripts/deploy.test.sh` 통과.
- [ ] 배포(승인 범위 안): `scripts/deploy.sh forecast --dry-run`으로 변경을 확인하고 `scripts/deploy.sh forecast`. ledger에 이미지 빌드 시간, 이미지 크기(`imageSizeInBytes`), 모델 사본 시간, Pod 생성부터 노드 Ready까지와 노드 Ready부터 Pod Ready까지의 시간, 노드의 인스턴스 타입과 AZ, 노드의 남은 CPU와 메모리를 적는다. 15분 안에 준비되지 않으면 Pod의 이벤트와 로그를 적고 멈춘다. 모델 읽기가 텍스트 임베딩 모델을 요구해 실패하면 멈추고 보고한다. `Chronos3Pipeline`의 호출이 모델 카드와 다르면 `pipeline.py`만 고친다.
- [ ] 확인: 노드가 NodePool `gpu`의 On-Demand 노드이고 private 서브넷에 있다. `kubectl --context icn-eks-01 -n spot-monitor exec deploy/spot-monitor-api`로 API Pod 안에서 `http://spot-monitor-chronos:8080/healthz`를 호출하면 5초 안에 연결되지 않는다. `kubectl --context icn-eks-01 -n spot-monitor port-forward svc/spot-monitor-chronos 18080:8080`으로는 `/readyz`가 200이다. 둘 중 하나가 다르면 멈추고 보고한다. 이후의 측정은 `--url http://127.0.0.1:18080`으로 한다.
- [ ] 측정 `shape`: 시계열 2개(2,160 스텝)를 보낸다. 실제 응답의 필드, 배열 길이(168), `item_id`와 순서가 계약 파일과 같은지와 분위수가 교차하지 않는지를 ledger에 적는다. `/readyz`의 GPU 이름과 메모리 최고값을 적는다. 응답이 계약과 다르면 서버를 고치고 계약 파일은 그대로 둔다.
- [ ] 측정 `short`, `flat`: 관측 4개인 시계열 하나(400인지), 그 시계열과 정상 시계열을 함께 보낸 요청(요청 전체가 400인지), 2,160 스텝이 모두 같은 값인 시계열. 상태 코드, 오류 코드, 값이 유한한지를 적는다.
- [ ] 측정 `size`: 2,160 스텝 시계열 128, 256, 512, 1,024개의 요청 크기, 응답 크기, 지연(각 3회), GPU 메모리 최고값. 선택 규칙: 지연이 60초 이하이고 GPU 메모리 최고값이 20 GB 이하인 가장 큰 값을 요청 하나의 시계열 수로 쓴다.
- [ ] 측정 `pass`: 네 리전 스냅샷에서 가격이 있는 AZ 시계열 수와 점수 구성 수를 세고 실제 이력으로 전체를 순서대로 보낸다. 전체 시간, 요청별 지연의 중앙값과 최댓값, 실패 수를 적는다. 판단 규칙: 40분 이하이면 매시간 전체를 실행한다. 넘으면 "이 계획이 정한 것"의 6개 묶음 규칙을 `forecast.json`의 `generalGroups`에 설정한다. dev box의 자격 증명으로 테이블 읽기가 거부되면 멈추고 보고한다.
- [ ] 측정을 마치면 `port-forward`를 끝낸다. 다음 Task까지 하루 넘게 쉬면 `scripts/deploy.sh forecast --off`를 실행한다.

### Task 2: 예측 타입, 계산 함수, 저장 키

**Files:** Create `packages/shared/src/forecast.ts`, `forecast.test.ts`. Modify `packages/shared/src/index.ts`, `packages/store/src/keys.ts`, `keys.test.ts`.

**Interfaces (Produces):**
- 상수: `GRID_SEC = 3600`, `CONTEXT_STEPS = 2160`, `MIN_STEPS = 5`, `PREDICTION_STEPS = 168`, `QUANTILES = [0.1, 0.5, 0.9]`, `PATH_STEPS = [6, 12, 24, 48, 72, 96, 120, 144, 168]`, `FORECAST_HORIZONS = ['24h', '7d']`, `HORIZON_STEPS = { '24h': 24, '7d': 168 }`, `REFERENCE_DAYS = 14`, `STALE_SEC = 10800`, `PRICE_BAND_PCT = 2`, `ACCURACY_MIN_SAMPLES = 20`, `ADVICE_TOLERANCE_PCT = 0.5`
- `type Horizon = '24h' | '7d'`, `Direction = 'up' | 'flat' | 'down'`, `Confidence = 'high' | 'medium' | 'low'`, `SkipReason = 'short' | 'value' | 'engine'`
- `QuantilePoint { step: number; low: number; mid: number; high: number }`, `HorizonForecast { horizon: Horizon; targetAt: number; low: number; mid: number; high: number; direction: Direction }`
- `SeriesForecast { last: number; avg7: number; historyDays: number; horizons: HorizonForecast[]; path: QuantilePoint[] }`, `AzForecast extends SeriesForecast { az: string; azId: string }`, `ScoreForecast extends SeriesForecast { configId: string; kind: 'type' | 'family' }`
- `ForecastExplanation { madeAt: number; basedOn: number; recommendedAz: string; confidence: Confidence; summary: { ko: string; en: string }; rationale: { ko: string; en: string } }`
- `ForecastAccuracy { horizon: Horizon; scope: 'own' | 'group'; n: number; backtestN: number; mape: number; mapePrev: number; mapeAvg7: number; hitRate: number }`
- `ForecastSummary { type: string; region: string; model: string; generatedAt: number; price: { azs: AzForecast[]; lowestAz: string; skipped: Array<{ az: string; reason: SkipReason }> } | null; score: ScoreForecast | null; scoreMissing: 'no-config' | SkipReason | null; explanation: ForecastExplanation | null; accuracy: { price: ForecastAccuracy[]; score: ForecastAccuracy[] } }`. 시각은 모두 epoch 초, 가격은 시간당 USD, `generatedAt`은 이력이 끝나는 정시, `model`은 서빙 서버가 알려 주는 모델 표시(`chronos-3-base@b65dbfd2` 형태), `historyDays`는 격자 스텝 수를 24로 나눈 몫이다. 계획 4의 `get_forecast`가 이 모양을 그대로 받는다.
- 저장 모양: `StoredSeries { last: number; avg7: number; days: number; q: number[][]; at?: number }`(`q[i]`는 `PATH_STEPS[i]`의 `[P10, P50, P90]`. `at`은 Task 6이 쓴다), `RegionForecast { region: string; generatedAt: number; model: string; prices: Record<string, Record<string, StoredSeries>>; scores: Record<string, StoredSeries>; skipped: Record<string, SkipReason> }`(`prices`는 타입, AZ 이름 순서의 키), `EvalCell { n: number; ape: number; apePrev: number; apeAvg7: number; hits: number; bt: number }`(합계), `EvalDay { madeAt: number; price: Record<string, Partial<Record<Horizon, EvalCell>>>; score: Record<string, Partial<Record<Horizon, EvalCell>>> }`, `AdviceCell { n: number; hits: number; baseHits: number }`, `AccuracyFile { builtAt: number; price: { own: EvalDay['price']; gpu: Partial<Record<Horizon, EvalCell>>; general: Partial<Record<Horizon, EvalCell>> }; score: { own: EvalDay['score']; all: Partial<Record<Horizon, EvalCell>> }; advice: Partial<Record<Horizon, AdviceCell>> }`
- 함수: `gridEnd(now: number): number`, `gridSample(points: readonly SeriesPoint[], asOf: number): number[] | null`, `baselines(points, asOf): { last: number; avg7: number } | null`, `clipPrice(v: number, od: number | null): number`, `clipScore(v: number): number`, `storedSeries(o: { steps: number; base: { last: number; avg7: number }; rows: number[][]; clip(v: number): number }): StoredSeries | null`, `toSeriesForecast(s: StoredSeries, generatedAt: number, kind: 'price' | 'score'): SeriesForecast`, `directionOf(kind: 'price' | 'score', mid: number, last: number): Direction`, `lowestAz(azs: AzForecast[]): string`, `apePct(pred: number, actual: number): number`, `emptyCell(): EvalCell`, `addSample(cell: EvalCell, s: { actual: number; low: number; mid: number; high: number; last: number; avg7: number }, backtest?: boolean): void`, `mergeCells(a: EvalCell, b: EvalCell): EvalCell`, `accuracyOf(cell: EvalCell, horizon: Horizon, scope: 'own' | 'group'): ForecastAccuracy`, `priceStats(points, asOf): { min90: number; max90: number; avg90: number; change7dPct: number | null; change30dPct: number | null; changes30d: number }`, `scoreProfile(points, from: number, to: number): { days: number; cells: Array<number | null> | null }`, `shiftProfile<T>(cells: readonly T[], offsetHours: number): T[]`, `adviceHit(actualByAz: Record<string, number>, az: string): boolean`, `isStale(generatedAt: number, now: number): boolean`
- 키(`store/keys.ts`): `forecastLatestKey(region) = 'forecast/latest/<region>.json.gz'`, `forecastHistoryKey(day, region) = 'forecast/history/<day>/<region>.json.gz'`, `forecastEvalKey(day) = 'forecast/eval/<day>.json.gz'`, `FORECAST_BACKTEST_KEY = 'forecast/eval/backtest.json.gz'`, `FORECAST_ACCURACY_KEY = 'forecast/accuracy.json.gz'`, `forecastPk(region, type) = 'F#<region>#<type>'`, `SK_EXPLAIN = 'x'`, `explainHistorySk(madeAt) = 'x#<madeAt>'`, `PK_FORECAST_USE = 'F#use'`, `forecastDaySk(day) = 'day#<day>'`, `forecastVisitorSk(visitor, hour) = 'v#<visitor>#<hour>'`

- [ ] 테스트(격자): `gridEnd(1800003599)`는 1800000000. `asOf = 1800000000`에서 점 `[[asOf - 200 * 3600, 0.10], [asOf - 2 * 3600 - 1, 0.12]]`의 `gridSample`은 길이 201이고 앞 198개가 0.10, 뒤 3개가 0.12다. 둘째 점이 `asOf - 2 * 3600 + 1`이면 뒤 2개만 0.12다. 3,000시간 전에 시작한 시계열은 길이 2,160이다. 스텝이 4개이면 null, 5개이면 길이 5다. 빈 배열과 `asOf` 이후의 점만 있는 배열은 null이고 `asOf` 이후의 점은 격자에 없다. 결과에 `NaN`이 없다.
- [ ] 테스트(기준 예측과 범위): `baselines([[asOf - 14 * 86400, 0.10], [asOf - 302400, 0.20]], asOf)`는 `{ last: 0.20, avg7: 0.15 }`. 이틀 전에 시작한 시계열 `[[asOf - 172800, 0.3]]`의 `avg7`은 0.3이다. `clipPrice(-0.01, 0.5)`는 0, `clipPrice(0.7, 0.5)`는 0.5, `clipPrice(0.7, null)`은 0.7. `clipScore(0.2)`는 1, `clipScore(11.4)`는 10, `clipScore(6.6)`은 6.6.
- [ ] 테스트(`storedSeries`): 행 9개 `[0.09, 0.10, 0.12]`와 `steps` 480이면 `days` 20, `q`의 길이 9, 값은 소수 6자리로 반올림. 행이 8개이거나 값에 `NaN`이 있거나 자른 뒤 P50이 0 이하이면 null. 자른 뒤에도 P10 <= P50 <= P90이다(`[0.6, 0.7, 0.8]`을 On-Demand 0.5로 자르면 `[0.5, 0.5, 0.5]`).
- [ ] 테스트(`toSeriesForecast`, `directionOf`): `generatedAt` G에서 `horizons`는 `[{ horizon: '24h', targetAt: G + 86400, ... }, { horizon: '7d', targetAt: G + 604800, ... }]`이고 값은 `q[2]`와 `q[8]`이다. `path`의 `step`은 `PATH_STEPS`와 같다. 가격의 방향은 `(0.103, 0.1)` up, `(0.101, 0.1)` flat, `(0.097, 0.1)` down, `(0.1, 0)` flat. 점수의 방향은 `(7.6, 7)` up, `(7.4, 7)` flat, `(5.5, 7)` down. `lowestAz`는 24시간 P50이 가장 낮은 AZ이고 같으면 현재 가격, 그다음 이름 순서다.
- [ ] 테스트(오차): 표본 `(actual 0.10, low 0.09, mid 0.11, high 0.12, last 0.10, avg7 0.12)`와 `(actual 0.20, low 0.09, mid 0.10, high 0.12, last 0.10, avg7 0.10)`을 더한 셀의 `accuracyOf`는 `n` 2, `mape` 30, `mapePrev` 25, `mapeAvg7` 35, `hitRate` 0.5(소수 9자리까지 비교). `actual`이 0이면 표본을 더하지 않는다. `backtest`가 true인 표본은 `bt`도 1 늘린다. `n`이 0인 셀의 `accuracyOf`는 `NaN`이 아니라 0이다.
- [ ] 테스트(통계와 점수 평균): 90일 동안 값이 0.10 하나인 시계열의 `priceStats`는 `min90`, `max90`, `avg90` 모두 0.10, `change7dPct` 0, `changes30d` 0이다. 이력이 5일이면 `change7dPct`와 `change30dPct`는 null이다. `scoreProfile`은 13일 구간에서 `{ days: 13, cells: null }`. 14일 동안 3이고 월요일 00~01시(UTC)에만 9인 시계열은 `cells[0]` 9, `cells[1]` 3, 길이 168이다. `shiftProfile(cells, 9)[9]`는 `cells[0]`이다.
- [ ] 테스트(권고와 키): `adviceHit({ a: 0.10, b: 0.1004 }, 'b')` true, `adviceHit({ a: 0.10, b: 0.11 }, 'b')` false, 없는 AZ는 false. `isStale(G, G + 10800)` false, `isStale(G, G + 10801)` true. 키 함수는 위 문자열과 같고 `explainHistorySk`는 사전 순서가 시간 순서다.
- [ ] RED 확인 후 구현, `npx vitest run packages/shared packages/store` 통과.

### Task 3: 서빙 클라이언트와 입력 만들기

**Files:** Create `packages/collector/src/forecast/engine.ts`, `engine.test.ts`, `http.ts`, `http.test.ts`, `input.ts`, `input.test.ts`. Modify `packages/collector/src/testing/fakes.ts`. npm 의존성은 추가하지 않는다.

**Interfaces (Produces):**
- `EngineSeries { id: string; start: number; values: number[] }`(`start`는 첫 값의 시각, 간격은 `GRID_SEC`), `ForecastEngine { start(): Promise<{ model: string }>; predict(series: EngineSeries[]): Promise<Map<string, number[][]>> }`(`start`는 서버가 준비될 때까지 기다린 뒤 모델 표시를 반환한다. `predict`의 값은 `PATH_STEPS` 순서의 `[P10, P50, P90]`이고 결과에 없는 id는 실패한 시계열이다), `EngineError extends Error { kind: 'unavailable' | 'failed' }`
- `requestBody(series: EngineSeries[], batchSize: number): object`, `parseResponse(raw: unknown, series: EngineSeries[]): Map<string, number[][]>`(Task 1A의 계약 파일 `serving/chronos/contract/*.json`이 기준이다)
- `makeHttpEngine(o: { url: string; fetch?: typeof fetch; sleep?: (ms: number) => Promise<void>; readyWaitMs?: number; timeoutMs?: number }): ForecastEngine`(`GET <url>/readyz`, `POST <url>/predict`, `content-type: application/json`. 기본값은 준비 대기 600,000 ms, 요청 제한 시간 120,000 ms)
- `predictAll(engine: ForecastEngine, series: EngineSeries[], chunk: number): Promise<{ rows: Map<string, number[][]>; requests: number }>`
- `priceSeriesId(region, type, az) = 'p|<region>|<type>|<az>'`, `scoreSeriesId(region, configId) = 's|<region>|<configId>'`, `readPoints(table: TableStore, pk: string, asOf: number): Promise<SeriesPoint[]>`(90일, 오름차순), `priceTargets(snapshot: RegionSnapshot): Array<{ type: string; az: string; azId: string; od: number | null }>`, `scoreTargets(snapshot: RegionSnapshot): Array<{ configId: string; kind: 'type' | 'family' }>`
- `fakeEngine(o?: { model?: string; down?: boolean; fail?(series: EngineSeries[]): 'unavailable' | 'failed' | null; drop?: string[] }): ForecastEngine & { calls: EngineSeries[][] }`(마지막 값의 0.95배, 1배, 1.08배를 모든 스텝에 반환한다. `down`이면 `start`가 `unavailable`을 던진다)

- [ ] 테스트(`requestBody`, `parseResponse`): 계약 파일의 요청과 같은 시계열로 만든 본문이 계약 파일과 같다(`inputs[i]`는 `{ target, item_id, start }`, `start`는 ISO 8601 문자열, `parameters`는 `{ prediction_length: 168, freq: '1h', quantile_levels: [0.1, 0.5, 0.9], batch_size }`). 계약 파일의 응답에서 시계열마다 행이 9개이고 `q[2]`가 24번째 스텝의 세 분위수다. 길이가 168이 아닌 배열, `NaN`이나 문자열이 든 배열, 요청에 없는 `item_id`는 결과에 넣지 않는다. 응답이 JSON이 아니면 빈 결과가 아니라 오류를 던진다.
- [ ] 테스트(`makeHttpEngine`의 `start`, 가짜 `fetch`): `/readyz`가 200이면 본문의 `model`을 반환한다. 503이거나 연결되지 않으면 10초 뒤에 다시 묻고 600초가 지나면 `EngineError`(`unavailable`)를 던진다. 세 번째에 200이면 기다린 시간은 20초다.
- [ ] 테스트(`makeHttpEngine`의 `predict`, 가짜 `fetch`): 연결 실패, 제한 시간 초과, 503, 500은 1초, 4초, 16초 뒤에 다시 보내고 네 번째에도 실패하면 `EngineError`를 던진다(연결 실패와 503은 `unavailable`, 나머지는 `failed`). 400과 413은 다시 보내지 않고 묶음을 반으로 나눠 각각 한 번 보낸다. 시계열 8개 중 하나가 계속 거부되면 호출은 1 + 2 + 2 + 2번이고 결과에 7개가 있다. 요청 주소는 `url`의 `/predict`이고 다른 호스트로 보내지 않는다.
- [ ] 테스트(`predictAll`): 시계열 600개와 `chunk` 256이면 요청 3번(256, 256, 88)이고 순서가 입력과 같다. 빈 입력은 요청 0번이다. 한 묶음이 `EngineError`를 던지면 그대로 던진다.
- [ ] 테스트(`input`): `priceTargets`는 `spot`이 null인 AZ를 빼고 타입, AZ 이름 순서다. `scoreTargets`는 `scoreConfigs`의 구성마다 하나다. `readPoints`는 `asOf`의 90일 전 날짜부터 읽고 날짜 항목의 점을 시간 순서로 잇는다.
- [ ] RED 확인 후 구현, `npx vitest run packages/collector` 통과.

### Task 4: 오차 평가와 백테스트 계산

**Files:** Create `packages/collector/src/forecast/evaluate.ts`, `evaluate.test.ts`.

**Interfaces (Produces):**
- `BACKTEST_CUT_SEC = 604800`, `pairKey(region, type) = '<region>|<type>'`, `configKey(region, configId) = '<region>|<configId>'`
- `Sample = { actual: number; low: number; mid: number; high: number; last: number; avg7: number }`
- `dueSamples(points: readonly SeriesPoint[], stored: StoredSeries, madeAt: number, asOf: number, done: (h: Horizon) => boolean): Array<{ horizon: Horizon; sample: Sample }>`(실제 값은 `valueAt(points, 목표 시각)`)
- `backtestSeries(points, asOf: number): { cut: number; values: number[]; base: { last: number; avg7: number } } | null`(`cut = asOf - BACKTEST_CUT_SEC` 이후의 점을 보지 않는다)
- `mergeEvalDay(prev: EvalDay | null, madeAt: number, add: Array<{ kind: 'price' | 'score'; key: string; horizon: Horizon; sample: Sample; backtest?: boolean }>): EvalDay`
- `rollup(days: EvalDay[], backtest: EvalDay | null, isGpu: (pairKey: string) => boolean, now: number): AccuracyFile`
- `adviceCells(items: Array<{ basedOn: number; recommendedAz: string; lowestNowAz: string }>, actualAt: (az: string, t: number) => number | null, azs: string[], asOf: number): Partial<Record<Horizon, AdviceCell>>`

- [ ] 테스트(`dueSamples`): `madeAt` M, `asOf = M + 86400`이면 24시간 표본 하나이고 7일 표본은 없다. `asOf = M + 86399`이면 표본이 없다. `asOf = M + 604800`이고 `done('24h')`가 true이면 7일 표본만 있다. 실제 값은 목표 시각 1초 뒤의 변경을 보지 않는다. 목표 시각 이전의 점이 없으면 표본이 없다.
- [ ] 테스트(`backtestSeries`): `asOf - 3 * 86400`에 0.50으로 바뀐 시계열의 격자 마지막 값은 바뀌기 전 값이고 `base.last`도 그렇다. 기준 시점 이전의 스텝이 5개 미만이면 null이다. 격자는 기준 시점의 정시에서 끝난다.
- [ ] 테스트(`mergeEvalDay`): 같은 `(kind, key, horizon)`의 표본을 한 번에 여러 개 더하면 한 셀에 합쳐진다. 이미 그 셀이 있는 `prev`에 다시 더하면 셀이 바뀌지 않는다(같은 날 두 번 실행). 24시간 셀만 있는 `prev`에 7일 표본을 더하면 두 셀이 모두 있다.
- [ ] 테스트(`rollup`): 91일 전의 날은 세지 않는다. `own`은 키별 합계, `gpu`와 `general`은 `isGpu`로 나눈 합계다. 백테스트 객체의 셀은 `bt`와 함께 더해진다. 날이 하나도 없으면 빈 객체이고 `NaN`이 없다. 하루가 빠진 목록도 나머지를 더한다.
- [ ] 테스트(`adviceCells`): 권고 AZ의 실제 가격이 최저가의 0.5% 이내이면 `hits`, `lowestNowAz`가 그러면 `baseHits`가 는다. 목표 시각이 `asOf` 이후인 항목과 실제 가격이 없는 AZ가 있는 항목은 세지 않는다.
- [ ] RED 확인 후 구현, `npx vitest run packages/collector/src/forecast` 통과.

### Task 5: 설명 패키지 `packages/forecast`와 `effort` 측정

**Files:** Create `packages/forecast/package.json`, `tsconfig.json`, `src/index.ts`, `src/input.ts`, `input.test.ts`, `src/explain.ts`, `explain.test.ts`, `src/limits.ts`, `limits.test.ts`, `src/records.ts`, `records.test.ts`, `src/run.ts`, `run.test.ts`, `scripts/explain-check.mjs`. Modify `tsconfig.json`, `vitest.config.ts`(별칭 `@spot-monitor/forecast`와 프로젝트 `forecast`), `Dockerfile`, `scripts/infra.test.mjs`, `packages/api/package.json`, `packages/collector/package.json`, `package-lock.json`.

**Interfaces (Produces):**
- `ExplainInput { type: string; region: string; spec: { vcpu: number; memGiB: number; gpu: string | null }; onDemand: number | null; interruption: string | null; score: { last: number; h24: number[]; h7d: number[]; historyDays: number } | null; azs: Array<{ az: string; last: number; savingsPct: number | null; historyDays: number; stats: ReturnType<typeof priceStats>; h24: number[]; h7d: number[]; direction24: Direction; direction7d: Direction }>; accuracy: ForecastAccuracy[] }`, `buildExplainInput(o: { summary: ForecastSummary; spec: InstanceSpec; onDemand: number | null; interruption: Interruption | null; stats: Record<string, ReturnType<typeof priceStats>> }): ExplainInput`
- `EXPLAIN_MODEL = 'global.anthropic.claude-sonnet-5-5'`, `type Effort = 'low' | 'medium' | 'high'`, `ExplanationSchema`(zod: `recommendedAz`, `confidence`, `summary.ko`, `summary.en`, `rationale.ko`, `rationale.en`), `checkExplanation(input: ExplainInput, out: z.infer<typeof ExplanationSchema>): 'az' | 'digits' | 'length' | null`
- `ExplainResult = { ok: true; value: Omit<ForecastExplanation, 'madeAt' | 'basedOn'>; usage: { input: number; output: number } } | { ok: false; reason: 'refusal' | 'parse' | 'az' | 'digits' | 'length' | 'timeout' | 'api'; billed: boolean }`, `Explainer { explain(input: ExplainInput): Promise<ExplainResult> }`
- `makeBedrockExplainer(o: { region: string; effort: Effort; timeoutMs?: number; client?: { messages: { parse(body: object, options?: object): Promise<unknown> } } }): Explainer`, `fixedExplainer(): Explainer`(Bedrock을 호출하지 않는다. `lowestAz`를 권고하고 정해진 문장을 반환한다)
- `createLimits(o: { table: TableStore; now(): number; perDay: number; perVisitorHour: number }): { reserve(visitor: string | null): Promise<{ ok: true } | { ok: false; reason: 'limit-day' | 'limit-visitor' }>; usage(): Promise<{ day: string; used: number; limit: number }>; visitorLeft(visitor: string): Promise<number> }`(`visitor`가 null이면 하루 목록 실행이고 하루 한도만 센다)
- `readExplanation(table, region, type): Promise<ForecastExplanation | null>`, `writeExplanation(table, region, type, e: ForecastExplanation & { lowestNowAz: string }): Promise<void>`(현재 항목과 이력 항목, `ttl` 90일), `explanationHistory(table, region, type): Promise<Array<ForecastExplanation & { lowestNowAz: string }>>`
- `runExplain(deps: { table: TableStore; explainer: Explainer; limits: ReturnType<typeof createLimits>; now(): number; cacheSec: number }, req: { type: string; region: string; visitor: string | null; basedOn: number; lowestNowAz: string; input(): Promise<ExplainInput> }): Promise<{ explanation: ForecastExplanation | null; made: boolean; refused: 'limit-day' | 'limit-visitor' | 'failed' | null }>`

- [ ] 테스트(`buildExplainInput`): AZ가 4개인 요약에서 `azs`가 4개이고 `h24`는 `[P10, P50, P90]`, `savingsPct`는 On-Demand가 null이면 null이다. `score`가 없는 요약은 `score: null`이다. JSON 문자열의 길이가 12,000자 이하다(약 3,000 토큰).
- [ ] 테스트(`makeBedrockExplainer`, 가짜 `client`): 요청 본문의 `model`은 `global.anthropic.claude-sonnet-5-5`, `max_tokens` 4000, `output_config.effort`는 설정값, `output_config.format`이 있다. 본문에 `thinking`, `tool_choice`, `temperature`, `top_p`, `top_k` 키가 없다. `stop_reason: 'refusal'`은 `{ ok: false, reason: 'refusal', billed: true }`. `parsed_output`이 null이면 `parse`. 입력에 없는 AZ는 `az`. 요약이 121자이거나 근거가 401자이면 `length`. 문장에 "0.0345"나 "12%"가 있으면 `digits`이고 "ap-northeast-2a", "24시간", "7일", "90일"은 통과한다. 제한 시간을 넘기면 `{ reason: 'timeout', billed: true }`, 요청이 나가기 전의 오류(자격 증명)는 `{ reason: 'api', billed: false }`. 성공하면 `usage`가 응답의 `input_tokens`와 `output_tokens`다.
- [ ] 테스트(`createLimits`, `MemoryTableStore`): 하루 2회에서 세 번째 예약은 `limit-day`이고 그 뒤 `usage().used`는 2다. 방문자당 1회에서 같은 방문자의 같은 시간 두 번째는 `limit-visitor`이고 하루 카운터는 1이다. 다른 방문자와 다음 시간은 통과한다. `visitor`가 null이면 방문자 카운터를 만들지 않는다. 하루 5회에서 동시에 20번 예약하면 5번만 통과하고 카운터는 5다. 카운터 항목에 `ttl`이 있다. 날짜는 UTC 기준이다.
- [ ] 테스트(`runExplain`): 12시간 안의 설명이 있으면 `made: false`이고 예약도 호출도 없다. 12시간이 지났으면 호출한다. 한도에 도달하면 `refused`와 저장된 설명(없으면 null)을 반환하고 호출이 없다. 설명기가 `billed: true`로 실패하면 `refused: 'failed'`이고 카운터는 그대로다. `billed: false`로 실패하면 카운터를 되돌린다. 같은 쌍의 동시 요청 3개는 호출 1번이다. 성공하면 현재 항목과 이력 항목이 저장되고 `basedOn`과 `lowestNowAz`가 들어 있다.
- [ ] 테스트(연결): `infra.test.mjs`의 Dockerfile 테스트가 `packages/forecast`의 `package.json`과 `dist` 복사를 요구한다. `packages/shared`는 `@spot-monitor/forecast`를 가져오지 않는다(브라우저 번들에 SDK가 들어가지 않는다).
- [ ] RED 확인 후 구현, `npx vitest run packages/forecast scripts` 통과.
- [ ] 측정(`scripts/explain-check.mjs --efforts low,medium,high --runs 3`, dev box, 합계 30회 이하): AZ 4개의 고정 입력으로 `effort`마다 지연, `input_tokens`, `output_tokens`, `stop_reason`, 검사 결과를 ledger에 적는다. 선택 규칙: 3회 모두 유효한 가장 낮은 단계를 쓴다. 문장을 읽어 입력과 어긋나는 내용이 있으면 한 단계 올린다. `low`의 최대 지연이 30초를 넘으면 멈추고 보고한다. 프롬프트를 한 번 고친 뒤에도 `digits` 위반이 있으면 규칙을 금액 표기(`$`, `USD`, "달러", `%`가 없는 소수)만 거부하도록 좁히고 그 사실을 적는다. 측정한 토큰 수로 호출당 비용과 월 상한을 다시 계산해 적는다.

### Task 6: `forecast` 수집 작업

**Files:** Create `packages/collector/src/config/forecast.json`, `packages/collector/src/forecastConfig.ts`, `forecastConfig.test.ts`, `packages/collector/src/jobs/forecast.ts`, `forecast.test.ts`. Modify `packages/collector/src/deps.ts`, `cli.ts`, `runJob.ts`, `index.ts`, `testing/fakes.ts`.

**Interfaces (Produces):**
- `forecast.json`: `{ "chunk": 256, "generalGroups": 1, "explain": [{ "type": "g6e.xlarge", "region": "us-east-1" }, ...] }`(8쌍은 "이 계획이 정한 것"의 목록), `ForecastConfig`, `parseForecastConfig(raw: unknown): ForecastConfig`(zod: `chunk` 16~1024, `generalGroups` 1~6, `explain` 8개 이하이고 중복 없음, 리전은 `regions.json`의 값), `FORECAST_CONFIG`
- `Deps.engine: ForecastEngine`, `Deps.explainer: Explainer`. `liveDeps`는 환경 변수 `CHRONOS_URL`(없으면 `forecast` 작업이 서버를 호출하기 전에 오류로 끝난다), `FORECAST_EFFORT`, `FORECAST_PER_DAY`를 읽고 `makeHttpEngine`을 쓴다. `localDeps`는 `fakeEngine`과 `fixedExplainer`를 쓴다.
- `JobName`에 `'forecast'`, CLI `forecast [--backtest-only]`와 사용법 문구
- `runForecast(deps: Deps, o?: { config?: ForecastConfig; backtestOnly?: boolean }): Promise<JobResult>`(`count`는 이번 실행이 예측을 쓴 시계열 수)
- `StoredSeries.at`(Task 2)의 뜻: 이번 실행이 갱신하지 않아 이전 객체에서 옮긴 값의 예측 시각. 없으면 객체의 `generatedAt`이다.

- [ ] 테스트(설정): 기본 파일이 통과하고 8쌍이 모두 다르다. 9쌍, 같은 쌍 두 번, 없는 리전, `chunk` 8은 거부한다.
- [ ] 테스트(한 번의 실행, `fakeDeps`): 리전마다 `forecast/latest/<region>.json.gz`가 생기고 `generatedAt`은 `gridEnd(now)`, `model`은 엔진의 `start()`가 반환한 값이다. `prices`에는 스냅샷에 가격이 있는 AZ만 있고 `scores`에는 점수 구성마다 하나가 있다. On-Demand 가격이 0.5인 타입의 분위수는 0.5를 넘지 않는다. 점수의 분위수는 1~10이다. 객체 메타데이터에 `built-at`이 있다.
- [ ] 테스트(뺀 시계열): 격자 스텝이 4개인 AZ와 점수 구성은 엔진 호출에 없고 `skipped`에 `short`다. 엔진이 반환하지 않은 id는 `engine`, 값이 유효하지 않은 id는 `value`다. 90일 동안 변하지 않은 시계열은 엔진에 보내고 결과를 그대로 쓴다. 점수 이력이 20시간인 구성은 `days` 0으로 저장된다.
- [ ] 테스트(실패): 엔진이 한 리전의 요청에서 `EngineError`를 던지면 그 리전의 이전 객체가 바이트 그대로 남고 다른 리전은 쓰인다. 실행은 `forecast: <region>`을 담은 오류로 끝나고 수집 상태에 `err`가 기록된다. 스냅샷이 없는 리전도 같은 방식이다. 엔진의 `start()`가 `EngineError`를 던지면 어떤 객체도 쓰지 않고 실행이 `forecast: engine`을 담은 오류로 끝난다.
- [ ] 테스트(묶음): `generalGroups` 6이면 GPU 타입과 점수와 하루 목록의 타입은 매 실행에 엔진으로 가고 나머지 일반 타입은 여섯 실행에 한 번 간다. 이번에 가지 않은 타입은 이전 객체의 값을 `at`과 함께 유지한다. 이전 객체가 없는 첫 실행은 전부 보낸다.
- [ ] 테스트(하루 한 번의 일): 그 UTC 날짜의 `forecast/history/<day>/<region>.json.gz`가 없으면 이번 실행이 쓰고 있으면 쓰지 않는다. 전날 이력이 있고 24시간이 지났으면 `forecast/eval/<전날>.json.gz`에 24시간 셀이 생기고 같은 시각에 다시 실행해도 셀이 같다. 7일 전 이력은 7일 셀을 더한다. 하루를 건너뛰어도 사흘 전까지의 이력을 평가한다. `forecast/accuracy.json.gz`가 다시 쓰인다.
- [ ] 테스트(백테스트): `forecast/eval/backtest.json.gz`가 없으면 가격 시계열의 7일 전 격자를 엔진에 보내고 표본을 그 객체에 쓴다. 엔진이 받은 격자에 기준 시점 이후의 값이 없다. 객체가 있으면 다시 하지 않는다. `backtestOnly`는 백테스트만 하고 `latest`, 이력, 설명을 쓰지 않으며 객체가 있어도 다시 한다. 점수 시계열은 백테스트에 없다.
- [ ] 테스트(하루 목록의 설명): 목록의 쌍마다 오늘 만든 설명이 없으면 `runExplain`을 `visitor: null`로 한 번 호출한다. 같은 날 다음 실행은 호출하지 않는다. 예측이 없는 쌍은 건너뛰고 로그에 남긴다. 설명기가 실패해도 실행은 실패하지 않는다. 하루 한도에 도달했으면 호출하지 않는다. 목록 쌍의 설명 이력으로 `accuracy.advice`가 계산된다.
- [ ] RED 확인 후 구현, `npx vitest run packages/collector` 통과.

### Task 7: 전체 실행 측정과 모델 크기 결정

**Files:** Modify `packages/collector/src/config/forecast.json`(측정 결과에 따라 `chunk`, `generalGroups`), 계획의 숫자가 바뀌면 이 문서.

- [ ] dev box에서 `node packages/collector/dist/cli.js forecast --backtest-only`를 실제 테이블과 버킷, `port-forward`한 서빙 서버(`CHRONOS_URL=http://127.0.0.1:18080`)로 실행한다(쓰는 객체는 `forecast/eval/backtest.json.gz` 하나다). 전체 시간, 요청 수, 뺀 시계열 수와 사유별 개수, GPU와 일반의 두 시점별 `mape`, `mapePrev`, `mapeAvg7`, `hitRate`, `n`을 ledger에 적는다. 전체 시간으로 Task 1B의 매시간 실행 판단을 다시 확인한다.
- [ ] 실행 구간의 테이블 `ConsumedReadCapacityUnits`를 CloudWatch에서 읽어 매시간 실행의 월 읽기 비용을 추정해 적는다. 월 30 USD를 넘으면 리전별 이력 캐시 객체 안을 보고에 넣는다(구현하지 않는다).
- [ ] `scripts/deploy.sh forecast --model large`(large 모델 사본을 만들고 Pod를 다시 시작한다. 서빙이 몇 분 멈춘다) 뒤 같은 명령을 다시 실행하고 같은 값과 `/readyz`의 GPU 메모리 최고값을 적는다. large가 메모리 부족(413)으로 묶음을 나누면 `chunk`를 반으로 줄여 한 번 더 측정한다.
- [ ] 선택 규칙: large의 `mape`가 GPU와 일반 모두, 두 시점 모두에서 base보다 상대값으로 10% 이상 낮고 전체 시간이 40분 이하이면 large를 유지한다. 아니면 `scripts/deploy.sh forecast --model base`로 되돌리고 `--backtest-only`를 한 번 더 실행해 저장된 백테스트가 배포된 모델의 것이 되게 한다. 선택한 모델과 근거를 ledger에 적는다.
- [ ] Chronos-3 P50이 직전 값 기준보다 좋지 않으면 그대로 기록하고 화면도 그대로 표시한다(설계 11). 계획을 바꾸지 않는다.

### Task 8: API

**Files:** Create `packages/api/src/data/visitorPass.ts`, `visitorPass.test.ts`, `packages/api/src/data/forecast.ts`, `forecast.test.ts`, `packages/api/src/routes/forecast.ts`, `forecast.test.ts`. Modify `packages/api/src/routes/presence.ts`, `data/objectCache.ts`, `data/status.ts`, `app.ts`, `config.ts`, `packages/api/package.json`, `packages/shared/src/api.ts`, 관련 테스트.

**Interfaces (Produces):**
- `createVisitorPass(o: { key: Buffer; now(): number; ttlSec?: number }): { issue(visitor: string): { pass: string; exp: number }; visitorOf(pass: string | undefined): string | null }`(쿠키 키에서 용도 `visitor-pass`로 유도한 키의 HMAC, 기본 600초)
- `POST /api/presence/pass`: 200 `{ pass, exp }`, 방문자 쿠키가 없거나 유효하지 않으면 401 `{ error: 'visitor' }`, 헤더 `x-spot-monitor: 1`이 없거나 다른 사이트의 요청이면 403 `{ error: 'cross-site' }`
- `ObjectCache.forecast(region: string): RegionForecast | null`, `ObjectCache.accuracy(): AccuracyFile | null`, `cacheKeys()`에 리전별 `forecastLatestKey`와 `FORECAST_ACCURACY_KEY`
- `createForecastData(o: { cache: ObjectCache; table: TableStore; now(): number }): { readForecast(type: string, region: string): Promise<ForecastSummary | null> }`. 계획 4가 주입받는 함수는 이 `readForecast`다. 가격 예측도 점수 예측도 없는 쌍과 그 리전이 제공하지 않는 타입은 null이다.
- `ForecastUsage { day: string; used: number; limit: number }`, `ForecastResponse { forecast: ForecastSummary | null; usage: ForecastUsage; profile: { days: number; cells: Array<number | null> | null } | null }`, `ExplainResponse { forecast: ForecastSummary | null; made: boolean; refused: 'limit-day' | 'limit-visitor' | 'failed' | 'no-forecast' | null; usage: ForecastUsage; visitorLeft: number }`(`shared/api.ts`)
- `GET /api/forecast?type=<type>&region=<region>`: `ForecastResponse`, `cache-control: no-store`. `POST /api/forecast/explain`: 본문 `{ type, region }`, 헤더 `x-spot-monitor: 1`과 `x-visitor-pass`, 응답 `ExplainResponse`. 통과권이 없거나 유효하지 않으면 401 `{ error: 'pass' }`.
- `Config.forecast: { perDay: number; perVisitorHour: number; cacheSec: number; effort: Effort }`(환경 변수 `FORECAST_PER_DAY` 300, `FORECAST_PER_VISITOR_HOUR` 10, `FORECAST_CACHE_HOURS` 12, `FORECAST_EFFORT`), `AppDeps.explainer?: Explainer`(없으면 `dataDir`가 설정된 서버는 `fixedExplainer`, 그 밖에는 `makeBedrockExplainer`)
- `StatusResponse.forecast?: ForecastUsage & { generatedAt: Record<string, number | null> }`, `EXPECTED_INTERVAL_SEC.forecast = 3600`

- [ ] 테스트(통과권): 발급한 값의 `visitorOf`는 그 방문자다. 601초 뒤, 한 글자를 바꾼 값, 다른 키로 만든 값, 빈 값은 null이다. `POST /api/presence/pass`는 쿠키가 있으면 200, 없으면 401, 헤더가 없으면 403이고 `sec-fetch-site: cross-site`도 403이다. 기존 `GET`과 `POST /api/presence`의 테스트는 그대로 통과한다.
- [ ] 테스트(`readForecast`): 객체의 `StoredSeries`가 `horizons` 2개와 `path` 9개로 바뀌고 `price.azs`는 AZ 이름 순서, `lowestAz`가 있다. 점수는 타입의 점수 구성(`scoreConfigIdFor`)으로 찾고 구성이 없으면 `scoreMissing: 'no-config'`, `skipped`에 있으면 그 사유다. `at`이 있는 타입의 `generatedAt`은 `at`이다. 설명 항목이 있으면 `explanation`에 들어간다. 정확도는 자기 표본이 20개 이상이면 `scope: 'own'`, 아니면 GPU 또는 일반 전체의 `group`, 표본이 전혀 없으면 빈 배열이다. 객체가 없는 리전, 없는 타입, 그 리전이 제공하지 않는 타입은 null이다. 결과를 JSON으로 바꾼 문자열에 `NaN`과 `null`인 숫자 필드가 없다.
- [ ] 테스트(`GET /api/forecast`): 쿠키 없이 200이고 `usage`가 있다. `type=../x`, `region=zz`, 값이 빠진 요청은 400이다. 예측이 없는 쌍은 200과 `forecast: null`이다. 점수 이력이 14일 이상인 구성은 `profile.cells`의 길이가 168이고 13일이면 `cells: null`과 `days: 13`이다. 테이블 읽기는 같은 쌍에 60초 동안 한 번이다.
- [ ] 테스트(`POST /api/forecast/explain`): 통과권이 유효하고 12시간 안의 설명이 없으면 설명기를 한 번 호출하고 `made: true`, `visitorLeft: 9`다. 같은 요청을 다시 보내면 `made: false`이고 호출이 없다. 방문자 한도에 도달하면 `refused: 'limit-visitor'`와 저장된 설명이 오고 호출이 없다. 하루 한도도 같다. 예측이 없는 쌍은 `no-forecast`이고 한도를 차감하지 않는다. 통과권이 없으면 401, 만료되면 401, 헤더 `x-spot-monitor`가 없으면 403, 본문이 2 KB를 넘으면 413, 없는 리전은 400이고 모두 호출과 차감이 없다. 설명기가 실패하면 200과 `refused: 'failed'`이고 `forecast.explanation`은 이전 값이다.
- [ ] 테스트(상태와 권한): `/api/status`의 `forecast.used`가 오늘의 카운터이고 `generatedAt`에 리전별 값이 있다(객체가 없으면 null). `forecast` 작업의 `expectedIntervalSec`은 3600이다. API 패키지의 소스에 `CHRONOS_URL`과 `makeHttpEngine`이 없다(API는 서빙 서버를 호출하지 않는다).
- [ ] RED 확인 후 구현, `npx vitest run packages/api packages/shared` 통과.

### Task 9: 화면 로직

**Files:** Create `packages/web/src/app/visitorPass.ts`, `visitorPass.test.ts`, `packages/web/src/views/forecast/rows.ts`, `rows.test.ts`, `packages/web/src/views/forecast/cards.ts`, `cards.test.ts`. Modify `packages/web/src/app/api.ts`, `api.test.ts`.

**Interfaces (Produces):**
- `postJson<T>(path: string, body: unknown, headers?: Record<string, string>): Promise<T>`(실패는 기존 `HttpError`)
- `getVisitorPass(): Promise<string>`(만료 30초 전까지 메모리에 유지. 401이면 `GET /api/presence`로 쿠키를 받은 뒤 한 번 다시 요청한다), `resetVisitorPass(): void`
- `forecastPath(type: string, region: string): string`, `forecastRegion(query: URLSearchParams): string`(없거나 잘못된 값은 홈 리전)
- `ForecastRow { t: number; value: number | null; low: number | null; high: number | null }`, `chartRows(o: { history: readonly SeriesPoint[]; forecast: SeriesForecast; generatedAt: number; days?: number }): ForecastRow[]`(`t`는 밀리초. 과거는 6시간 간격, 예측 시점의 행은 세 값이 모두 현재 값, 그 뒤는 `path`)
- `cardTypes(o: { watch: readonly string[]; offered(type: string): boolean; focus: string | null; shown: number }): { cards: string[]; missing: string[]; more: number }`
- `defaultAz(summary: ForecastSummary): string | null`(설명의 권고 AZ가 예측에 있으면 그 AZ, 아니면 `lowestAz`), `scoreRange(f: HorizonForecast): { mid: number; low: number; high: number }`(정수로 반올림), `profileRows(cells: ReadonlyArray<number | null>, offsetHours: number, dayNames: readonly string[]): Array<{ x: string; y: string; value: number }>`

- [ ] 테스트(`getVisitorPass`, 가짜 `fetch`): 첫 호출은 `POST /api/presence/pass`를 헤더 `x-spot-monitor: 1`과 함께 한 번 보낸다. 만료 전의 두 번째 호출은 요청이 없다. 만료 30초 전부터는 다시 요청한다. 401이면 `GET /api/presence` 뒤 한 번만 다시 보내고 그래도 401이면 `HttpError`다.
- [ ] 테스트(`chartRows`): 14일의 과거 행은 57개(6시간 간격, 양 끝 포함)이고 `low`와 `high`가 null이다. 예측 시점의 행은 `value`, `low`, `high`가 모두 `last`다. 그 뒤 9개 행의 `t`는 `generatedAt + step * 3600`초의 밀리초이고 `value`는 P50이다. 이력이 3일뿐이면 과거 행은 13개다. 이력이 비어 있으면 예측 행만 있다. 결과에 `NaN`이 없다.
- [ ] 테스트(`cardTypes`): 관심 타입 15개 중 그 리전이 제공하는 13개와 `shown` 12이면 `cards` 12개, `more` 1, `missing` 2개다. `focus`가 관심 목록에 없으면 맨 앞에 추가하고 있으면 맨 앞으로 옮긴다. `focus`가 그 리전에 없으면 `missing`에 넣는다. 관심 목록이 비고 `focus`도 없으면 모두 비어 있다.
- [ ] 테스트(나머지): `defaultAz`는 권고 AZ가 `price.azs`에 없으면 `lowestAz`, `price`가 null이면 null이다. `scoreRange`는 `{ low: 6.4, mid: 7.5, high: 8.6 }`을 `{ low: 6, mid: 8, high: 9 }`로 바꾼다. `profileRows`는 null인 칸을 빼고 `offsetHours` 9에서 UTC 월요일 0시의 값이 월요일 9시 칸에 온다. `forecastRegion`은 `region=zz`에서 홈 리전이다.
- [ ] RED 확인 후 구현, `npx vitest run packages/web/src/app packages/web/src/views/forecast` 통과.

### Task 10: 예측 화면

**Files:** Create `packages/web/src/views/forecast/ForecastView.tsx`, `ForecastView.module.css`, `ForecastView.test.tsx`, `ForecastCard.tsx`, `ForecastChart.tsx`, `AccuracyBlock.tsx`, `ScoreProfile.tsx`. Modify `packages/web/src/App.tsx`, `App.test.tsx`, `components/TopBar.tsx`, `TopBar.test.tsx`, `views/type/TypeView.tsx`, `TypeView.test.tsx`, `views/collect/CollectView.tsx`, `CollectView.test.tsx`, `packages/shared/src/i18n/ko.ts`, `en.ts`, `i18n.test.ts`.

**Interfaces (Produces):** 경로 `/forecast?region=<region>&type=<type>`(`SCREENS`에 `{ path: '/forecast', label: 'nav.forecast' }`를 `/gpu` 다음에 추가), `ForecastView()`, `ForecastCard({ type, region })`, `ForecastChart({ kind, rows, generatedAt, label })`, 타입 화면의 링크 "예측 보기", 수집 상태의 작업 이름 `forecast.job`과 호출 수 행.

- [ ] 테스트(화면): 리전 선택(`Segmented`, 네 리전)이 주소의 `region`을 바꾼다. 관심 타입마다 카드가 하나이고 12개를 넘으면 "더 보기"가 다음 12개를 표시한다. 그 리전에 없는 타입은 한 줄로 모아 표시한다. 관심 목록이 비어 있으면 안내 문장과 현황 화면 링크가 보인다. `type`이 주소에 있으면 그 타입의 카드가 맨 앞이고 관심 목록에 없으면 "관심 목록에 추가" 버튼이 있다.
- [ ] 테스트(카드의 가격): 머리에 타입, 모델 이름, 예측 시각, "추정"이 있다. AZ 선택의 기본값은 `defaultAz`이고 바꾸면 차트와 두 시점의 값이 바뀐다. 두 시점마다 P50, P10~P90 범위, 방향이 글자로 있다(색만으로 구분하지 않는다). 차트는 `LineChart`에 `lower`, `upper`, `bandFrom="forecast"`, `annotations`의 `forecast`(`from`은 예측 시각)를 전달한다. 이력이 14일 미만이면 "이력 N일: 참고용", 예측 시각이 3시간보다 오래되면 "오래됨"과 시각이 보인다. `skipped`의 AZ는 "이력이 짧아 예측 없음" 같은 사유 문장으로 표시한다. `price`가 null이면 차트 대신 사유가 있다.
- [ ] 테스트(카드의 점수): 중앙값을 정수로, 범위를 "6~9"처럼 표시하고 "리전 단위"와 점수 구성(타입 또는 계열)을 적는다. 이력이 14일 미만이면 "이력 14일 미만: 참고용", 하루 미만이면 "이력 1일 미만"으로 표시한다. `scoreMissing`이 `short`이면 "관측이 5개 미만이라 예측 없음", `no-config`이면 "점수를 수집하지 않는 타입"이다. 차트의 `yDomain`은 `[1, 10]`이다. `profile.cells`가 있으면 `Heatmap`(요일 x 시간, 브라우저 시간대)이 보이고 없으면 보이지 않는다.
- [ ] 테스트(설명): 설명이 있으면 요약, 근거, 권고 AZ, 신뢰 수준, 설명 시각과 "가격 기준 권고(추정)"가 보인다. 설명의 `basedOn`이 지금 예측과 다르면 "이전 예측 기준 설명"이 보인다. 없으면 "설명 실행" 버튼이 있고 누르면 통과권을 받아 `POST /api/forecast/explain`을 보낸다. 요청하는 동안 버튼은 비활성이고 상태를 `aria-live`로 알린다. `refused`마다 문장이 다르다(`limit-visitor`: 남은 횟수 0과 다음 시간, `limit-day`: 오늘 한도, `failed`: 다시 시도, `no-forecast`). 남은 횟수가 버튼 옆에 있다. 영어에서는 영어 문장을 표시한다.
- [ ] 테스트(오차): 가격과 점수 각각 두 시점의 Chronos-3 P50 오차, 직전 값 오차, 7일 평균 오차, 범위 적중률(기대값 80%와 함께), 표본 수를 표로 표시한다. `scope`가 `group`이면 "이 타입의 표본이 적어 GPU 전체 값"처럼 적는다. `backtestN`이 0보다 크면 "백테스트 표본 N개 포함"을 적는다. 배열이 비면 "평가할 예측이 아직 없음"이다. 표의 행 높이는 36px이다.
- [ ] 테스트(연결): `TopBar`에 "예측"이 있고 `/forecast`에서 현재 화면으로 표시된다. 타입 화면의 "예측 보기"는 `/forecast?region=<지금 리전>&type=<타입>`으로 간다(전체 리전이면 홈 리전). 수집 상태에 작업 "예측"과 "오늘 설명 호출 n / 300"이 보인다. `ko`와 `en`의 `forecast.*` 키가 같고 한국어 문구에 "보장", "확실", "반드시"가 없다.
- [ ] RED 확인 후 구현, `npx vitest run packages/web packages/shared` 통과.

### Task 11: 개발 데이터, e2e, 매니페스트, 배포 후 검증

**Files:** Modify `scripts/make-dev-data.mjs`, `make-dev-data.test.mjs`, `fixtures/dev-data/**`, `infra/k8s/cronjobs.yaml`, `infra/k8s/api.yaml`, `scripts/deploy.sh`, `deploy.test.sh`, `scripts/infra.test.mjs`, `scripts/verify-lib.mjs`, `verify-lib.test.mjs`, `verify-live.mjs`, `verify-live.test.mjs`, `packages/web/src/pwa/swConfig.test.ts`, `packages/web/e2e/a11y.spec.ts`. Create `packages/web/e2e/forecast.spec.ts`.

- [ ] `make-dev-data.mjs`가 `fakeEngine`과 `fixedExplainer`로 `runForecast`를 실행해 리전별 예측 객체, 백테스트와 정확도 객체, 하루 목록의 설명 항목을 쓴다. 점수 이력은 한 구성에 15일, 한 구성에 2일, 한 구성에 3시간을 만든다. 가격이 90일 동안 변하지 않는 타입 하나를 둔다.
- [ ] `cronjobs.yaml`에 CronJob `spot-monitor-forecast`(`"25 * * * *"`, `activeDeadlineSeconds: 3300`, 인자 `forecast`, Pod 라벨 `app.kubernetes.io/name: spot-monitor-forecast`, 환경 변수 `CHRONOS_URL`(`http://spot-monitor-chronos.spot-monitor.svc:8080`)과 `FORECAST_EFFORT`, 요청 CPU 250m과 메모리 512Mi, 한도 CPU 1과 메모리 1Gi, 나머지는 advisor와 같다)를 추가한다. `api.yaml`에 `FORECAST_EFFORT`를 추가하고 `CHRONOS_URL`은 넣지 않는다(테스트로 확인한다). `deploy.sh manifests`는 Deployment `spot-monitor-chronos`가 없으면 매니페스트를 적용하지 않고 `forecast`를 먼저 실행하라고 알린다. `infra.test.mjs`의 이름 목록과 일정 표를 6개 작업에 맞게 고친다. 새 치환 변수는 없다.
- [ ] e2e `forecast.spec.ts`: 관심 타입을 추가하면 카드가 생긴다. AZ를 바꾸면 값이 바뀐다. "설명 실행" 뒤 요약이 보이고 다시 열어도 남아 있다. 리전을 바꾸면 주소와 카드가 바뀐다. 점수 이력 15일인 타입에 Heatmap이 있고 2일인 타입에는 "참고용"이 있다. 360x800에서 가로로 넘치지 않는다. `a11y.spec.ts`는 `SCREENS`를 돌므로 `/forecast`가 포함되는지 확인하고 카드가 있는 상태(`/forecast?type=...`)를 추가한다.
- [ ] `swConfig.test.ts`: `/api/forecast/explain`과 `/api/presence/pass`가 어떤 규칙에도 맞지 않는다.
- [ ] `verify-lib`의 `forecastProblems(body, { now })`: `forecast`가 null이 아니다, `generatedAt`이 3시간 이내다, AZ마다 `horizons`가 2개이고 P10 <= P50 <= P90이다, 점수가 있거나 `scoreMissing`이 있다. `verify-live`: 홈 리전 스냅샷의 첫 GPU 타입으로 `/api/forecast`가 통과한다. 통과권 없는 `POST /api/forecast/explain`은 401, 헤더 없는 요청은 403이다. Deployment `spot-monitor-chronos`의 준비된 Pod가 1개이고 그 노드가 NodePool `gpu`의 On-Demand 노드이며 private 서브넷에 있다. `placementProblems`는 서빙 Pod에만 `gpu` NodePool을 허용하고 나머지 Pod에는 지금처럼 `general`을 요구한다. CronJob `spot-monitor-forecast`의 마지막 Job이 성공했다. 브라우저에서 `/forecast?type=<그 타입>`에 두 시점의 값이 보인다.
- [ ] `npm run check`, `npm run e2e` 통과.

### Task 12: 리뷰, 수정, 배포, 확인

- [ ] 새 리뷰어 한 명의 전체 리뷰와 수정 한 번.
- [ ] 배포 전 노드 배치 확인, 백필 Job 없음 확인, 서빙 Pod 준비 확인(`scripts/deploy.sh status`), `scripts/deploy.sh image`, `scripts/deploy.sh manifests --dry-run`, `scripts/deploy.sh manifests`, 배포 후 노드 배치 확인.
- [ ] 첫 실행: `kubectl --context icn-eks-01 -n spot-monitor create job spot-monitor-forecast-first --from=cronjob/spot-monitor-forecast`. 완료를 기다려 로그의 전체 시간, 요청 수, 리전별 시계열 수, 뺀 시계열의 사유별 개수, 하루 목록 설명의 성공 수를 ledger에 적고 그 Job을 삭제한다. 하루 목록의 설명이 성공했으면 collector 역할의 Sonnet 호출이 확인된 것이다. Job의 Pod가 서빙 서버에 연결하지 못하면(NetworkPolicy가 허용해야 하는 경로다) 여기서 멈추고 보고한다. 로그의 요청 지연을 Task 1B의 `port-forward` 측정값과 비교해 적는다.
- [ ] `node scripts/verify-live.mjs` 통과. 실패하면 이 계획의 배포 직전에 동작하던 이미지(배포 전에 `scripts/deploy.sh status`로 확인해 ledger에 적는다. 계획 2b와 4가 먼저 배포되지 않았다면 `ee8688755e18`이고 `d1d8943f07be`보다 오래된 이미지로는 되돌리지 않는다)와 이전 매니페스트로 되돌리고 CronJob `spot-monitor-forecast`를 삭제한 뒤 `scripts/deploy.sh forecast --off`로 서빙 Pod를 0개로 줄인다(GPU 노드는 약 10분 뒤 없어진다). 예측 스택은 남겨 둔다.
- [ ] 다음 정시 실행 두 번의 Job이 성공하고 `generatedAt`이 한 시간씩 늘어나는지 확인한다. 다음 날 같은 시각에 `forecast/eval/<전날>.json.gz`가 생기고 화면의 표본 수가 늘었는지 확인한다.
- [ ] ledger에 측정한 비용(GPU 노드의 시간과 타입, CodeBuild 시간, 설명 호출 수와 토큰, 테이블 읽기)을 적는다. 작업을 하루 넘게 멈출 때와 계획을 중단할 때는 `scripts/deploy.sh forecast --off`를 실행한다.
