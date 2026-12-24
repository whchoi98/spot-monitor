# Spot Monitor

4개 리전(버지니아 북부, 오레곤, 도쿄, 서울)의 EC2 Spot 가격, 할인율, placement score, 중단 빈도 구간을 한 화면에서 비교하는 웹앱이다. 수집 CronJob과 API Pod가 EKS에서 동작하고 CloudFront와 VPC origin을 거쳐 접속한다.

- 설계: [docs/superpowers/specs/2026-12-19-spot-monitor-design.md](docs/superpowers/specs/2026-12-19-spot-monitor-design.md)
- 구현 계획: [docs/superpowers/plans/](docs/superpowers/plans/)

## 개요

Spot 인스턴스를 고를 때는 가격만으로 부족하다. 요청이 성공할 가능성과 중단 빈도까지 리전별로 비교해야 하는데 이 값들은 서로 다른 API와 페이지에 흩어져 있다. Spot Monitor는 이 값을 주기적으로 모아 한 화면에 표시하고 90일의 이력과 향후 7일의 예측을 함께 제공한다.

화면은 `/`(현황), `/find`(조건 검색), `/gpu`(GPU와 모델), `/forecast`(예측), `/collect`(수집 상태), `/architecture`(구조)로 나뉜다. 한국어와 영어를 지원하고 PWA로 설치할 수 있다.

## 주요 기능

- **Spot 현황** -- 4개 리전의 타입별 Spot 가격, 할인율, placement score, 중단 빈도 구간을 표와 그래프로 비교한다.
- **조건 검색** -- vCPU, 메모리, 아키텍처, 실행 시간 조건에 맞는 타입과 리전을 찾고 중단 없이 유지될 확률의 추정값을 표시한다.
- **GPU와 모델** -- 오픈웨이트 모델의 크기와 문맥 길이로 필요한 메모리를 계산해 들어갈 수 있는 GPU 타입을 표시한다.
- **예측** -- Chronos-3로 향후 7일의 가격과 placement score를 매시간 예측하고 단순 예측과 비교한 오차를 함께 표시한다.
- **챗봇** -- 수집한 데이터를 조회해 질문에 답하고 같은 데이터를 보여 주는 화면으로 연결한다.
- **수집 상태와 구조** -- 작업별 마지막 성공 시각과 오류, 시스템의 구조와 동작 흐름을 화면에서 확인한다.

## 아키텍처

수집 작업이 AWS와 공개 데이터를 읽어 DynamoDB와 S3에 저장하고, API가 저장된 값으로 응답하면 로드 밸런서와 CloudFront를 거쳐 브라우저에 표시된다.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/architecture/build/01-critical-path-ko_16x9_dark.png">
  <img src="docs/images/architecture/build/01-critical-path-ko_16x9_light.png" alt="데이터 원본, 수집 작업, DynamoDB와 S3, API, 내부 로드 밸런서, CloudFront, 브라우저 순서의 흐름, 그 아래에 모델용 S3, Chronos-3 서버, 예측 작업, Claude Sonnet 5.5, Claude Haiku 5.5">
</picture>

계층별 구성 요소와 설계 결정은 [docs/architecture.md](docs/architecture.md)에 있다.

## 사전 요구 사항

- Node.js 24 이상
- Python 3 (서빙 코드와 스크립트 테스트에 사용)
- 배포할 때만: Docker, AWS CLI, `kubectl`, `jq`, 기존 Amazon EKS 클러스터

## 설치 방법

```bash
# 저장소 복제
git clone https://github.com/whchoi98/spot-monitor.git
cd spot-monitor

# 의존성 설치, 로컬 환경 파일과 커밋 훅 준비
bash scripts/setup.sh
```

## 사용법

AWS 계정 없이 로컬 데이터로 사이트를 실행한다. 데이터는 `fixtures/`에 기록된 응답으로 만들며 실제 시세가 아니다.

```bash
npm run build       # 서버와 화면 빌드
npm run dev-data    # fixtures/dev-data에 로컬 데이터 생성

# http://localhost:8080
DATA_DIR=fixtures/dev-data DEV_AUTH=1 CHAT_FAKE_MODEL=1 node packages/api/dist/server.js
```

화면을 수정할 때는 위 서버를 켜 둔 채 개발 서버를 함께 실행한다.

```bash
npm run dev -w @spot-monitor/web
```

배포는 단계별로 실행한다. 모든 단계는 `--dry-run`을 지원한다.

```bash
scripts/preflight.sh --emit-env    # 계정의 값을 읽어 infra/env.local.sh 생성 (git에서 제외)
scripts/deploy.sh status           # 배포 상태와 사이트 주소
scripts/deploy.sh core --dry-run   # 변경 내용만 확인
```

## 환경 설정

로컬 실행에 쓰는 변수다. 전체 목록은 [.env.example](.env.example)에, 기본값과 허용 범위는 [packages/api/src/config.ts](packages/api/src/config.ts)에 있다. 배포한 Pod의 값은 `infra/k8s/`와 `scripts/deploy.sh`가 설정한다.

| 변수 | 설명 | 기본값 |
|------|------|--------|
| `DATA_DIR` | S3와 DynamoDB 대신 읽는 로컬 폴더 | 없음 |
| `DEV_AUTH` | `1`이면 로그인 없이 개발 사용자로 동작 | 없음 |
| `CHAT_FAKE_MODEL` | `1`이면 챗봇이 Bedrock 대신 준비된 답변을 사용 | 없음 |
| `PORT` | API 포트 | `8080` |
| `ACCESS` | `public`은 공개, `login`은 Cognito 로그인 | `login` |
| `TABLE_NAME`, `BUCKET_NAME` | `DATA_DIR`이 없을 때 사용하는 테이블과 버킷 | 없음 |

## 프로젝트 구조

```text
spot-monitor/
  packages/
    shared/       # 서버와 화면이 함께 쓰는 타입, 계산, 문구
    store/        # S3와 DynamoDB 접근
    collector/    # CronJob이 실행하는 수집과 예측 작업
    forecast/     # 예측 설명
    api/          # API 서버
    web/          # React 화면과 Playwright 테스트
  serving/chronos/  # 예측 모델의 GPU 서버
  infra/          # CloudFormation 스택과 Kubernetes 매니페스트
  scripts/        # 배포, 점검, 로컬 데이터
  fixtures/       # 테스트에 쓰는 기록된 응답
  docs/           # 아키텍처, API, 설계 문서
```

## 개발

```bash
npm install
npm run check    # 타입 검사, 테스트, 식별자 검사
```

## 테스트

```bash
npm test                                       # 단위 테스트, 스크립트 테스트, Python 테스트
npx vitest run packages/api/src/app.test.ts    # 파일 하나만 실행
npm run e2e                                    # 빌드 후 Playwright 화면 테스트
```

## API 문서

API는 스냅샷, 카탈로그, 이력, 예측, 챗봇, 방문자 수를 제공하며 같은 출처의 화면에서 호출한다. 경로와 오류 코드는 [docs/api-reference.md](docs/api-reference.md)에 있다.

## 기여 방법

1. 브랜치를 만든다 (`git checkout -b feat/<주제>`)
2. `npm run check`를 통과시킨다. 공개 저장소이므로 계정 ID, VPC 자원 ID, CloudFront 주소, Cognito ID가 있으면 검사가 실패한다
3. 커밋 제목은 영어 명령문으로 쓴다 (`git commit -m 'Add the forecast job'`)
4. 브랜치를 푸시한다 (`git push origin feat/<주제>`)
5. Pull Request를 연다

개발 절차와 용어는 [docs/onboarding.md](docs/onboarding.md)에 있다.

## 연락처

- 관리자: [whchoi98](https://github.com/whchoi98)
- 문의와 버그 신고: [GitHub Issues](https://github.com/whchoi98/spot-monitor/issues)
