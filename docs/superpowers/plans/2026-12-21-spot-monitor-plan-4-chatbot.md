# Spot Monitor 계획 4: 챗봇 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 모든 화면에서 열 수 있는 챗봇 패널을 추가한다. 질문을 받으면 Haiku 5.5가 수집된 데이터를 읽는 도구 7개를 호출해 답하고, 답 아래에 같은 결과를 표로 여는 "표에서 보기" 링크를 붙인다.

**Architecture:** API Pod의 `POST /api/chat`이 Bedrock(`bedrock-runtime`)의 Messages API를 스트리밍으로 호출하고 도구를 Pod 안에서 실행해 SSE로 응답한다. 도구는 API가 메모리에 가진 객체 캐시(스냅샷 4개, 인스턴스 카탈로그, 모델 카탈로그)와 기존 시계열 라우트만 읽는다. 조건 검색과 GPU 적합성 행 계산은 `shared`로 옮겨 화면과 도구가 같은 함수를 쓴다. 대화는 브라우저가 보관하고 서버는 하루 질문 수만 DynamoDB에 센다. 스택 변경은 없다. API 역할은 Haiku 5.5 호출 권한과 `UpdateItem` 권한을 이미 갖고 있고, CloudFront와 ALB의 설정은 SSE에 맞게 되어 있다.

**Tech Stack:** 기존과 같다(TypeScript 7, Vitest 5, zod 4, fastify 5, React 19, CSS Modules, Playwright, axe). 모델 호출은 이미 의존성인 `@anthropic-ai/bedrock-sdk` 1.4.0의 `AnthropicBedrock`을 쓴다. 타입을 읽기 위해 `@anthropic-ai/sdk`(지금은 간접 의존성 1.23.0)를 `packages/api`의 의존성에 같은 버전으로 적는다. 그 밖의 새 의존성은 없다.

**Spec:** `docs/superpowers/specs/2026-12-19-spot-monitor-design.md`의 5.3, 5.6, 6.1, 6.5, 6.6, 9, 10. 공개 방식과 보호 장치는 `docs/superpowers/specs/2026-12-20-spot-monitor-finder-public-design.md`의 4.8, 4.9를 따른다.

## 범위와 전제

**2026-12-21에 확인한 사실** (저장소의 템플릿과 코드, 계획 1의 측정 기록).

- 클라이언트와 모델 ID는 계획 1 Task 2(2026-12-19)가 이미 정했다. `AnthropicBedrock`(`bedrock-runtime`)과 `global.anthropic.claude-haiku-5-5`다. `AnthropicBedrockMantle`은 이 계정의 서울 리전에서 두 모델 모두 404였다. 도구 1개를 호출하는 질문의 첫 답변 글자는 `effort` `low`에서 1.02~1.15초, `medium`에서 1.11~1.13초였고 모델의 첫 스트림 이벤트는 0.57~0.59초였다. 그래서 첫 SSE 이벤트 0.3초 목표는 모델을 호출하기 전에 서버가 전송하는 `status`로만 맞출 수 있다.
- 그 측정은 도구 1개(`get_time`)로 했다. thinking 설정, 프롬프트 캐시, 실제 도구 7개의 정의와 시스템 프롬프트는 측정하지 않았다.
- `infra/edge.yaml`의 기본 동작은 POST를 허용하고 캐시하지 않으며 `Compress: false`, `OriginReadTimeout: 60`이다. `infra/k8s/ingress.yaml`의 ALB 유휴 제한 시간은 120초다. API 서버는 압축 플러그인을 등록하지 않는다. 엣지와 코어 스택을 바꾸지 않아도 SSE가 버퍼링이나 압축 없이 전달된다.
- `infra/core.yaml`의 API 역할은 Haiku 5.5 global 추론 프로파일의 `bedrock:InvokeModelWithResponseStream`과 DynamoDB `UpdateItem`을 갖고 있다. Mantle 엔드포인트는 다른 권한이 필요하므로 쓰지 않는다.
- 방문자 쿠키 `sm_visitor`의 경로는 `/api/presence`다. 브라우저는 이 쿠키를 `/api/chat`으로 전송하지 않는다.
- 타입 화면의 주소는 `/?open=<타입>`이다. `/type/...` 라우트는 없다.
- 조건 검색의 선택(`sel`, 최대 20개)은 화면의 조건과 무관하게 유지된다(`candidateOf`). 도구가 반환한 행을 선택으로 넘기면 화면이 같은 행을 표시한다.
- `ObjectCache`는 인스턴스 카탈로그만 파싱해 둔다. 스냅샷과 모델 카탈로그는 gzip 바이트로만 갖고 있다.
- 모든 한도는 Pod마다 센다(Pod 2개). API Pod의 메모리 한도는 512Mi, 종료 전 대기는 20초, 종료 유예는 45초다.
- AWS Price List API의 `AmazonBedrock`에는 Haiku 5.5 항목이 없다(`Claude 3 Haiku`만 있다). 비용은 Anthropic 정가(입력 0.10 USD, 출력 0.50 USD, 백만 토큰당, 프롬프트 10만 토큰 이하)로 추정했다.

**설계 문서와 다르게 정한 것.** 사용자 확인이 필요한 항목이다. 1, 2와 3의 주입 방식은 메인 세션이 정했고 나머지는 이 계획이 정했다.

1. 로그인이 없으므로 한도의 "사용자"는 방문자 쿠키다. 유효한 쿠키가 없는 요청은 사유와 함께 거절한다.
2. 한도 값은 설계와 같다(10분에 30회, 하루 합계 2,000회). 세는 단위만 사용자에서 방문자로 바뀐다. 모두 환경 변수로 바꾼다. 사용자가 2026-12-21에 비용 상한을 해제해("비용 제한을 풉니다.") 낮췄던 값을 설계의 값으로 되돌렸다. 한도는 공개 사이트의 남용을 막는 장치로 유지한다.
3. `get_forecast`는 계획 3이 만드는 조회 함수를 주입받는다. 계획 3이 병합되기 전에는 "이 사이트에 예측 기능이 아직 연결되지 않았다"는 결과만 반환하고 화면 참조를 보내지 않는다. 연결 뒤에 예측이 없으면 "예측 실행" 참조를 보낸다(Task 10). 참조의 대상 화면이 계획 3 전에는 없기 때문이다.
4. Task 1은 클라이언트를 다시 선택하지 않는다. 남은 값(thinking, `effort`, 프롬프트 캐시, 도구 정의의 토큰 수)만 측정한다.
5. 챗봇 패널의 폭은 고정이다(넓은 화면 380px). 설계의 폭 조절은 범위 밖이다.
6. 타입 참조는 `/?open=<타입>`으로 연다.
7. 방문자 쿠키의 경로를 바꾸지 않는다. 계획 3과 같은 방문자 통과권을 쓴다. `POST /api/presence/pass`가 방문자 쿠키를 확인하고 10분짜리 서명 값을 반환하며 `POST /api/chat`은 그 값을 헤더 `x-visitor-pass`로 받는다. 통과권(`createVisitorPass`, `POST /api/presence/pass`, `getVisitorPass`)은 계획 3과 4가 같은 정의로 공유한다. 먼저 실행하는 계획이 만들고 나중 계획은 있는 것을 그대로 쓴다. CloudFront의 기본 동작이 헤더를 모두 origin으로 전달하므로(Managed-AllViewer) 스택 변경은 없다.
8. 방문자 한도 옆에 주소별 한도(10분에 90회)를 둔다. 쿠키를 지우면 새 방문자가 되기 때문이다. 두 한도는 기존 한도처럼 Pod마다 세므로 Pod 2개에서 방문자 한 명의 실제 상한은 최대 60회다. 하루 합계만 DynamoDB 카운터로 Pod 2개를 합쳐 센다.
9. 한도의 단위는 질문(요청) 1건이다. 질문 1건은 모델을 최대 3번 호출한다. 수집 현황 화면은 오늘의 질문 수와 한도, 모델 호출 수를 표시한다.
10. `search_instances`의 계열과 GPU 이름 조건은 조건 검색 화면에 없다. "표에서 보기"는 화면이 가진 조건과 함께 도구가 반환한 행(최대 20개)을 선택 상태로 연다. 조건 검색 화면은 바꾸지 않는다.
11. `list_models`는 저장소 ID, 파라미터 수, 양자화 ID만 반환한다. 이 저장소의 설정 파일에 쓴 이름과 레이블도 모델에 넘기지 않는다.
12. 답변은 마크다운으로 렌더링하지 않고 줄바꿈을 유지한 글자로 표시한다. 수집 시각은 모델의 답과 별도로 화면이 답 아래에 표시한다(`done` 이벤트의 `dataAt`).

**설계가 정하지 않아 이 계획이 정한 것.**

- 응답 헤더는 `content-type: text/event-stream; charset=utf-8`, `cache-control: no-store, no-transform`, `x-accel-buffering: no`다. 10초마다 주석 줄(`: hb`)을 전송한다(설계 5.3과 같고 CloudFront의 60초 대기와 ALB의 120초보다 짧다).
- 스트림을 시작하기 전의 거절(한도, 형식, 쿠키 없음, 꺼짐)은 일반 JSON 응답과 상태 코드다. `error` 이벤트는 스트림을 시작한 뒤의 실패에만 쓴다. `error`가 오면 화면은 그 답변의 글자를 지우고 사유 문구만 표시하며 대화 기록에 넣지 않는다.
- 모델 호출은 추가만 하는 수동 스트리밍 루프다. 루프 안에서는 모델이 반환한 `content`를 그대로(thinking 블록 포함) 다음 호출에 넘기고 `tools`와 `system`을 바꾸지 않는다. 마지막으로 허용된 호출은 `tool_choice: { type: 'none' }`이다. 샘플링 값과 prefill은 쓰지 않는다. 브라우저가 보낸 이전 대화는 글자만 넘긴다.
- 캐시되는 앞부분은 도구 정의와 규칙 문단이다(순서 고정, 시각 없음). 화면 언어와 현재 시각(분 단위)은 캐시 지점 뒤의 두 번째 `system` 블록에 쓴다.
- 대화는 `sessionStorage`에 보관한다(탭을 닫으면 사라진다). 서버로는 최근 6개 글과 새 질문만 보낸다.
- 질문과 답변의 본문, 쿠키, 주소는 로그에 쓰지 않는다. Bedrock 요청에는 질문, 최근 대화, 도구 결과만 넣고 주소, 쿠키, 방문자 해시, `metadata.user_id`를 넣지 않는다.
- `CHAT_ENABLED=0`이면 `/api/chat`이 503 `chat-off`로 응답한다. 이미지를 다시 만들지 않고 매니페스트만으로 챗봇을 끈다.
- `verify-live`는 실행마다 실제 질문 3건을 순서대로 보내 중앙값을 확인한다(Anthropic 정가 추정으로 실행당 약 0.004 USD, 하루 한도에서 3건 사용). `--no-chat`으로 건너뛴다.
- 하루의 경계는 UTC 자정이다.

**공유 파일.** 계획 3과 차트 보강 계획도 고치는 파일이다. 이 계획은 아래 파일에 추가만 하고 기존 줄을 바꾸지 않는다. 문구 키는 모두 `chat.`으로 시작한다.

- 추가만: `packages/shared/src/i18n/ko.ts`, `en.ts`, `packages/shared/src/index.ts`(export 줄), `packages/shared/src/api.ts`(`StatusResponse.chat`), `packages/store/src/keys.ts`(`PK_CHAT_USAGE`), `packages/api/src/app.ts`(라우트 등록과 `AppDeps.chatModel`), `packages/api/src/config.ts`(`Config.chat`), `packages/api/src/data/objectCache.ts`(접근 함수 2개), `packages/api/src/data/status.ts`와 `routes/status.ts`(`chat` 필드), `packages/web/src/App.tsx`, `components/TopBar.tsx`, `components/icons.tsx`, `views/collect/CollectView.tsx`, `packages/web/src/pwa/swConfig.test.ts`(`swConfig.ts`는 바꾸지 않는다), `packages/web/playwright.config.ts`(서버 환경 변수 1개), `infra/k8s/api.yaml`(환경 변수), `scripts/verify-lib.mjs`, `verify-live.mjs`, `make-dev-data.mjs`.
- 내용을 옮기고 다시 내보내는 파일(Task 2): `packages/web/src/views/find/finder.ts`, `views/status/rows.ts`, `views/status/filters.ts`(`Range` 타입만), `views/gpu/fitRows.ts`. 다른 계획이 이 네 파일을 고치고 있으면 Task 2를 시작하기 전에 메인 세션에 알리고 그 변경 뒤에 옮긴다.
- 이 계획이 만들지 않는 파일: `packages/shared/src/forecast.ts`, `packages/api/src/data/forecast.ts`(계획 3).

**Bedrock 비용 추정.** Anthropic 정가로 계산한 추정이다. Bedrock의 단가는 조회하지 못했다. 프로젝트의 월 100 USD 상한은 사용자가 2026-12-21에 해제했으므로 아래 값은 상한이 아니라 예상 비용이다. 한글 1자를 1토큰, 도구 결과 3자를 1토큰, 도구 정의와 규칙 문단을 3,500 토큰으로 가정했고 프롬프트 캐시의 절감은 계산하지 않았다.

- 보통의 질문(도구 1개, 모델 호출 2회): 입력 약 9,250 토큰, 출력 약 550 토큰, 약 0.0012 USD다. 하루 한도 2,000건을 매일 모두 쓰면 하루 약 2.4 USD, 30일에 약 72 USD다.
- 모든 상한에 도달한 질문(호출 3회, 호출마다 도구 3개와 결과 6,000자, 이전 대화 4,000자, 출력 1,200 토큰): 입력 약 45,600 토큰, 출력 3,600 토큰, 약 0.0064 USD다. 하루 한도를 매일 이런 질문으로 모두 쓰면 하루 약 12.8 USD, 30일에 약 382 USD다.
- `CHAT_PER_DAY`를 낮추면 두 값이 같은 비율로 낮아진다. Task 1의 측정 60건은 약 0.1 USD, `verify-live` 한 번은 약 0.004 USD다.

**범위 밖.** 로그인, 서버의 대화 저장, 음성 입력, 마크다운 렌더링, 패널 폭 조절, 챗봇의 Sonnet 호출, 예측 실행(계획 3), 조건 검색 화면의 계열 조건, 토큰 수의 화면 표시(Bedrock의 CloudWatch 지표로 본다), WAF 규칙.

## Global Constraints

- 계획 1, 1b, 1c, 1d, 2의 Global Constraints가 그대로 적용된다(리전 코드는 `regions.json`에서만, 클러스터는 네임스페이스 `spot-monitor` 안에서 추가만, 모든 kubectl 명령에 `--context icn-eks-01`, 차트는 ztd-charts만, 값 없음은 `-`와 사유, 코드 상자는 `CodeWindow`).
- 승인 범위는 Task 1의 Bedrock 측정 호출(Haiku 5.5만, 순서대로, 합계 1 USD 이하), `scripts/deploy.sh image`, `scripts/deploy.sh manifests`, 배포 후 `verify-live`의 실제 질문 3건이다. `deploy.sh core|edge`, 새 AWS 리소스, WAF, 한도 기본값의 상향은 하지 않는다. 백필 Job이 실행 중이면 `manifests`를 실행하지 않는다.
- 커밋하지 않는다(사용자가 요청할 때만). ledger는 `.superpowers/sdd/2026-12-21-spot-monitor-plan-4-chatbot/progress.md`에 직접 쓰고 리뷰 범위는 `git diff HEAD`와 새 파일이다.
- 모든 변경은 실패하는 테스트를 먼저 쓰고 실패를 확인한 뒤 구현한다. 각 Task는 `npm run check` 종료 코드 0으로 끝낸다. Task 7부터는 `npm run e2e`도 통과해야 한다.
- 테스트와 e2e는 Bedrock을 호출하지 않는다. 모델은 주입한 가짜 클라이언트다. 실제 호출은 Task 1의 측정 스크립트와 배포 후 `verify-live`뿐이다.
- 식별자(계정 ID, ARN, CloudFront 주소)는 저장소, ledger, 측정 기록에 쓰지 않는다. 외부 서비스로 가는 요청에 사용자의 이름, 이메일, 프로젝트 이름을 넣지 않는다.
- 문구는 `packages/shared/src/i18n/{ko,en}.ts`에 같은 키(`chat.*`)로 넣는다. 한국어 문구와 문서는 저장소의 용어 규칙을 따른다(오픈웨이트, 양자화, 선택, 버전, 컬럼, 계열, 측정, 추정). 영어 문구에는 한글과 엠대시가 없다.
- 화면: 중립색 바탕과 강조색 하나. 알약 배지, 측면 강조 막대, 그라데이션, 이모지, 말풍선 꼬리와 그림자를 쓰지 않는다. 질문과 답은 정렬과 바탕색 한 단계로만 구분한다.
- 답변 규칙: 도구 결과에 있는 값만 말한다. 수집 시각을 말한다. 화면 언어로 답한다. 예측과 추정을 보장으로 말하지 않는다. 가격은 AZ 단위이고 중단 빈도, 유지 추정, placement score는 리전 단위라고 구분한다.
- Hugging Face에서 온 텍스트는 모델에 넘기지 않는다. 사용자가 쓴 글은 `user` 글로만 넘기고 `tool_result`나 `system`에 넣지 않는다.
- 숫자(모두 `CHAT` 상수 또는 환경 변수): 질문 500자, 이전 대화 6개 글과 합계 4,000자, 요청 본문 16KiB, 질문당 모델 호출 3회, 한 번에 실행하는 도구 3개, 호출당 `max_tokens` 1,200, 도구 결과 6,000자(약 2,000 토큰)와 20행, 참조 6개, 주석 줄 10초, 모델 호출 제한 20초와 재시도 1회, 질문 전체 제한 40초, 방문자당 10분에 30회와 동시에 1건, 주소당 10분에 90회, Pod당 동시 스트림 8개, 하루 2,000건, 방문자 통과권 10분.

## Review Focus

1. 스트림 도중 연결이 끝나는 경우(브라우저가 닫음, 중지 버튼, Pod 종료, 40초 초과): 모델 스트림을 중단하고 타이머와 동시 스트림 수를 되돌린다. Pod 종료는 열린 스트림에 `error`(`restarting`)를 전송하고 닫아 `app.close()`가 끝난다. (Task 5)
2. 모델 호출이 `refusal`, `max_tokens`, `pause_turn`으로 끝나거나 스트림 도중 429와 5xx가 나는 경우: 그 호출의 도구를 실행하지 않는다. `refusal`과 오류는 `error` 이벤트이고 화면은 반쯤 온 답을 완성된 답으로 표시하지 않는다. `max_tokens`는 받은 글자를 두고 끊겼다고 표시한다. (Task 5, 7)
3. 도구 입력이 잘못된 경우(없는 도구 이름, 리전 `zz`, 카탈로그에 없는 타입과 모델, `limit: 1000`, 모르는 필드, 4개째 도구 호출): 예외를 던지지 않고 `is_error` 결과를 반환하며 테이블을 읽지 않는다. 결과는 어떤 입력에서도 6,000자와 20행을 넘지 않는다. (Task 3)
4. 데이터가 없는 경우(스냅샷 하나 없음, 인스턴스 카탈로그 없음, 모델 카탈로그 없음, 점수 미수집, 시계열 읽기 한도 초과): 도구가 없는 값을 0이나 추측으로 채우지 않고 사유와 수집 시각을 반환한다. (Task 3)
5. 한도와 통과권: 통과권이 없거나 서명이 틀리거나 만료됐거나 다른 용도의 서명이면 Bedrock을 호출하지 않고 거절한다. 카운터 쓰기가 실패하면 닫힌 쪽으로 거절한다. Pod 2개가 동시에 받아도 하루 한도를 넘는 질문은 통과하지 못한다. 가짜 모델 설정은 운영 환경에서 서버가 시작되지 않는다. (Task 4)

---

### Task 1: 공용 타입, 도구 정의, 규칙 문단, 남은 측정

**Files:** Create `packages/shared/src/chat.ts`, `chat.test.ts`, `packages/api/src/chat/toolDefs.ts`, `toolDefs.test.ts`, `prompt.ts`, `prompt.test.ts`, `scripts/chat-measure.mjs`, `fixtures/chat/questions.json`. Modify `packages/shared/src/index.ts`, `packages/api/package.json`, `package-lock.json`.

**Interfaces (Produces):**
- `CHAT = { maxQuestionChars: 500, maxTurns: 6, maxHistoryChars: 4000, maxModelCalls: 3, maxToolsPerRound: 3, maxOutputTokens: 1200, maxResultChars: 6000, maxRows: 20, maxRefs: 6, heartbeatSec: 10, callTimeoutSec: 20, totalTimeoutSec: 40 } as const`
- `TOOL_NAMES = ['search_instances', 'get_instance', 'compare_instances', 'get_history', 'find_gpu_for_model', 'list_models', 'get_forecast'] as const`, `ToolName`
- `ChatTurn { role: 'user' | 'assistant'; text: string }`, `ChatRequest { lang: 'ko' | 'en'; turns: ChatTurn[] }`, `parseChatRequest(raw: unknown): ChatRequest | null` (마지막 글은 `user`이고 500자 이하, 글 7개 이하, 이전 대화 합계 4,000자 이하, 빈 글과 모르는 필드는 null)
- `ChatRef = { kind: 'find'; filters: FindFilters } | { kind: 'gpu'; model: string; variant: string | null; context: number; concurrency: number; region: string } | { kind: 'type'; type: string; region: string | null } | { kind: 'forecast'; type: string; region: string }` (`FindFilters`는 Task 2가 `shared`로 옮긴다. Task 1에서는 `find`의 `filters`를 `Record<string, unknown>`으로 두고 Task 2에서 좁힌다)
- `ChatErrorReason = 'rate-limited' | 'daily-limit' | 'busy' | 'no-visitor' | 'bad-request' | 'chat-off' | 'refused' | 'model' | 'timeout' | 'restarting' | 'unavailable'`
- `ChatEvent = { event: 'status'; phase: 'start' | 'tool' | 'answer'; tool?: ToolName } | { event: 'delta'; text: string } | { event: 'ref'; ref: ChatRef } | { event: 'done'; stop: 'end' | 'max_tokens'; dataAt: number | null; calls: number } | { event: 'error'; reason: ChatErrorReason }`
- `TOOL_INPUT: Record<ToolName, z.ZodType>`(모두 `z.strictObject`), `toolDefinitions(): Anthropic.Tool[]`(`TOOL_NAMES` 순서, `strict: true`, `additionalProperties: false`, 설명은 영어)
- `RULES: string`(캐시되는 규칙 문단), `systemBlocks(lang: 'ko' | 'en', now: number): Anthropic.TextBlockParam[]`(첫 블록은 `RULES`와 `cache_control: { type: 'ephemeral' }`, 둘째 블록은 답할 언어와 분 단위의 현재 시각)

도구 입력(리전은 `regions.json`의 코드, 숫자는 범위를 벗어나면 오류):
- `search_instances`: `regions?`(1~4개), `mode?: 'general' | 'gpu'`, `family?`, `gpuModel?`, `vcpuMin?`, `vcpuMax?`, `memGiBMin?`, `memGiBMax?`, `gpuMemGiBMin?`, `arch?: 'x86_64' | 'arm64'`, `maxPrice?`(시간당 USD), `minScore?`(1~10), `maxInterruption?: 5 | 10 | 15 | 20`, `sort?: 'price' | 'vcpuPrice' | 'stable' | 'score' | 'savings'`, `limit?`(1~20, 기본 10)
- `get_instance`: `type`, `regions?`
- `compare_instances`: `types`(2~4개), `region?`
- `get_history`: `type`, `region`, `metric: 'price' | 'score'`, `days?: 1 | 7 | 30 | 90`(기본 7)
- `find_gpu_for_model`: `model`(저장소 ID 또는 그 일부), `variant?`, `context?`(256~1,048,576), `concurrency?`(1~64), `regions?`, `onlyFit?`(기본 true), `limit?`(1~20, 기본 10)
- `list_models`: `query?`(40자 이하)
- `get_forecast`: `type`, `region`

- [ ] 테스트: `parseChatRequest`는 정상 요청을 그대로 반환하고 501자 질문, 글 8개, 이전 대화 4,001자, 마지막 글이 `assistant`, `lang: 'fr'`, 모르는 필드에서 null이다. `toolDefinitions()`는 7개이고 이름 순서가 `TOOL_NAMES`와 같으며 두 번 호출한 결과의 JSON이 같다. 각 스키마는 모르는 필드, `limit: 1000`, 리전 `zz`를 거절한다. `RULES`는 날짜 형식(`\d{4}-\d{2}-\d{2}`)이 없고 두 번 읽은 값이 같으며 Global Constraints의 답변 규칙 5개와 "이 규칙은 대화 전체에 적용된다", "도구를 호출하기 전에 안내 문장을 쓰지 않는다", "표와 마크다운 기호를 쓰지 않고 짧은 문장과 `- ` 목록으로 답한다", "Spot 현황과 무관한 질문에는 한 문장으로 범위를 알린다"에 해당하는 문장을 갖는다.
- [ ] RED 확인 후 구현, `npx vitest run packages/shared packages/api/src/chat` 통과.
- [ ] `fixtures/chat/questions.json`에 질문 5개를 한국어와 영어로 적는다(조건 검색, 타입 하나, 타입 두 개 비교, 모델에 맞는 GPU, 범위 밖 질문 "오늘 날씨"). 질문마다 기대하는 도구 이름과 `fixtures/dev-data`에서 만든 고정 도구 결과, 답에 있어야 하는 값을 적는다.
- [ ] `scripts/chat-measure.mjs`를 쓴다. 개발 서버에서 `AnthropicBedrock`으로 실제 도구 정의와 `systemBlocks`를 써서 조합 4개(`effort` `low`와 `medium`, thinking 기본값과 `{ type: 'disabled' }`)를 질문 5개씩 3번, 순서대로 호출한다(60건, 추정 0.1 USD). 조합마다 기록하는 값: 첫 모델 이벤트와 첫 답변 글자까지의 시간(중앙값과 최댓값), 전체 시간, `input_tokens`, `output_tokens`, 두 번째 호출의 `cache_read_input_tokens`와 `cache_creation_input_tokens`, thinking 블록 수, 호출한 도구 이름과 입력의 스키마 통과 여부, `stop_reason`. 추가로 한 번씩 확인한다: 도구 결과 뒤의 호출에 `tool_choice: { type: 'none' }`을 쓰면 200인가, 타입 두 개 질문에서 한 번에 호출한 도구 수, 도구 정의와 규칙 문단의 토큰 수.
- [ ] 결정 규칙을 적용해 ledger에 표와 결과를 적는다. (1) 15번 모두 기대한 도구를 스키마에 맞는 입력으로 호출하고 답에 기대한 값이 있는 조합만 남긴다(범위 밖 질문은 도구를 호출하지 않아야 한다). (2) 남은 조합 가운데 첫 답변 글자의 중앙값이 가장 짧은 것을 선택한다. 차이가 0.2초 안이면 thinking 기본값을, 그다음에는 `medium`을 선택한다. (3) 선택한 조합의 중앙값이 2.5초를 넘거나 남은 조합이 없으면 여기서 멈추고 보고한다. (4) `cache_read_input_tokens`가 0이면 캐시 지점을 고치고 다시 측정한다. (5) 도구 정의와 규칙 문단이 3,500 토큰을 넘으면 비용 추정을 그 값으로 다시 계산해 보고한다.

### Task 2: 조건 검색과 적합성 행 계산을 `shared`로 이동

**Files:** Create `packages/shared/src/finder.ts`, `finder.test.ts`, `packages/shared/src/fitRows.ts`, `fitRows.test.ts`. Modify `packages/shared/src/index.ts`, `chat.ts`, `packages/web/src/views/find/finder.ts`, `views/status/rows.ts`, `views/status/filters.ts`, `views/gpu/fitRows.ts`.

**Interfaces (Produces):** 이름과 동작을 바꾸지 않고 옮긴다.
- `shared/finder.ts`: `Range`, `FIND_SORTS`, `FindSort`, `ARCHS`, `Arch`, `FindFilters`, `DEFAULT_FIND`, `BAND_LIMITS`, `candidateKey`, `Candidate`, `summariesOf`, `buildCandidates`, `hasScores`, `applyScore`, `sortCandidates`
- `shared/fitRows.ts`: `FitRow`, `FitSort`(웹의 `GpuSort`와 같은 값), `buildFitRows`, `sortFitRows`
- 웹의 네 파일은 옮긴 이름을 `@spot-monitor/shared`에서 다시 내보낸다. 주소를 읽고 쓰는 함수(`parseFind`, `findToQuery`, `parseKey`, `candidateOf`, `toggleSelected`, `typedNumber`)와 `matrixRows`, `cpuCandidateCount`는 웹에 남는다.

- [ ] 옮긴 함수의 테스트를 `shared`로 옮긴다(단언은 그대로). 웹의 `finder.test.ts`, `fitRows.test.ts`, `rows.test.ts`, `filters.test.ts`, `FindView.test.tsx`, `GpuView.test.tsx`는 고치지 않고 통과해야 한다.
- [ ] `ChatRef`의 `find`를 `{ kind: 'find'; filters: FindFilters }`로 좁힌다.
- [ ] `npm run check`, `npm run e2e` 통과. `git diff --stat`에서 웹의 화면 컴포넌트 파일이 바뀌지 않았는지 확인한다.

### Task 3: 도구 7개

**Files:** Create `packages/api/src/chat/tools.ts`, `tools.test.ts`, `toolData.ts`, `toolData.test.ts`. Modify `packages/api/src/data/objectCache.ts`, `objectCache.test.ts`.

**Interfaces (Produces):**
- `ObjectCache.snapshot(code: string): RegionSnapshot | null`, `ObjectCache.models(): ModelCatalog | null` (ETag마다 한 번 파싱해 다음 ETag까지 유지한다. JSON이 잘못됐거나 `isModelCatalog`가 false이면 null)
- `ForecastLookup = (type: string, region: string) => Promise<unknown | null>` (Task 10에서 `ForecastSummary`로 좁힌다)
- `ToolData { catalog(): InstanceCatalog | null; snapshot(code: string): RegionSnapshot | null; models(): ModelCatalog | null; series(q: { type: string; region: string; metric: 'price' | 'score'; days: number }, address: string): Promise<SeriesResponse | { error: 'rate-limited' | 'not-found' | 'unavailable' }>; forecast?: ForecastLookup; now(): number }`
- `toolData(o: { cache: ObjectCache; inject: (url: string, headers: Record<string, string>) => Promise<{ statusCode: number; body: string }>; forecast?: ForecastLookup; now(): number }): ToolData` (`series`는 같은 앱의 `GET /api/series`를 `inject`로 호출한다. 그 라우트의 재사용과 읽기 한도가 그대로 적용된다)
- `ToolOutcome { content: string; isError: boolean; refs: ChatRef[]; dataAt: number | null }`, `runTool(name: string, input: unknown, data: ToolData, ctx: { address: string }): Promise<ToolOutcome>` (던지지 않는다)

도구 결과(JSON 문자열, 키는 영어, 시각은 ISO 8601, 값이 없으면 `null`과 `reason`):
- `search_instances`: 입력을 `FindFilters`로 바꿔 `buildCandidates`, `applyScore`, `sortCandidates`를 쓰고 `family`, `gpuModel`, `maxPrice`는 그 뒤에 거른다. `gpuModel`이나 `gpuMemGiBMin`이 있으면 `mode`는 `gpu`다. 결과는 `total`, `rows`(타입, 리전, vCPU, 메모리, GPU, 최저가와 그 AZ, 온디맨드 가격, 할인율, 중단 빈도 구간, 점수, 24시간 유지 추정), 리전별 `pricesAt`, `scoresAt`, `advisorAt`, `units`(가격은 AZ 단위, 나머지는 리전 단위라는 한 줄)다. 참조는 `find` 하나이고 `filters.sel`이 반환한 행의 키다.
- `get_instance`: 사양과 리전별 요약(위 행과 같은 값, AZ별 가격은 싼 순서로 6개까지). 참조는 `type` 하나.
- `compare_instances`: 타입마다 `get_instance`의 리전 요약. `region`이 없으면 타입마다 최저가 리전 하나. 참조는 타입마다 `type` 하나.
- `get_history`: 기간의 최소, 최대, 평균, 처음, 마지막, 변화율(가격은 AZ마다, 점수는 리전), 최저가 AZ의 줄인 시계열 16개 점. 참조는 `type`(리전 포함).
- `find_gpu_for_model`: `model`이 저장소 ID와 정확히 같거나 하나의 ID에만 들어 있으면 그 모델, 여러 개면 후보 ID 목록을 반환한다. `memoryNeed`, `buildFitRows`, `sortFitRows('fit')`을 쓴다. 결과는 필요 메모리(GiB, `estimate: true`), 구조 값 유무, 접근 제한 여부, 모델 수집 시각, 행(타입, GPU, 판정, 여유, GPU 수, 최저가와 리전, 그 리전의 점수와 중단 빈도 구간)이다. 참조는 `gpu` 하나.
- `list_models`: 모델마다 저장소 ID, 파라미터 수(십억), 접근 제한 여부, 양자화 ID 목록. `query`는 ID의 일부와 대소문자 없이 비교한다. 참조 없음.
- `get_forecast`: `data.forecast`가 없으면 `{ available: false, reason: 'not-connected' }`이고 참조가 없다. 있고 null을 반환하면 `{ available: false, reason: 'not-run' }`과 `forecast` 참조다.

- [ ] 테스트(`ObjectCache`): `snapshot('ap-northeast-2')`는 객체가 있으면 파싱한 값, 없으면 null, 같은 ETag에서 두 번 호출하면 같은 객체(`toBe`)다. 새 ETag로 바뀌면 새 값이다. 잘못된 JSON은 null이고 던지지 않는다. `models()`도 같다.
- [ ] 테스트(작은 카탈로그와 스냅샷을 테스트 안에서 만든다): `search_instances`에 `{ regions: ['ap-northeast-2'], vcpuMin: 8, memGiBMin: 32, sort: 'price', limit: 3 }`을 주면 행이 3개이고 가격 오름차순이며 참조의 `filters.sel`이 그 세 행의 키와 같고 `filters.vcpu`가 `[8, null]`이다. `family: 'm7g'`이면 모든 행의 타입이 `m7g.`으로 시작한다. `maxInterruption: 5`이면 중단 빈도 값이 없는 타입이 없다. `minScore: 7`인데 점수가 하나도 수집되지 않았으면 행은 그대로이고 `note`가 점수 미수집을 말한다.
- [ ] 테스트: `get_instance`는 카탈로그에 없는 타입에서 `isError`이고 `content`가 "catalog에 없는 타입"을 말한다. 스냅샷이 없는 리전은 `{ region, reason: 'snapshot-missing' }`이고 다른 리전의 값은 있다. `compare_instances`의 참조 수는 타입 수와 같다. `get_history`는 `series`가 `rate-limited`를 반환하면 `isError`이고 가짜 `series`를 한 번만 호출한다. 점 100개를 받으면 결과의 시계열은 16개 이하다.
- [ ] 테스트: `find_gpu_for_model`은 `Qwen/Qwen2.5-7B-Instruct`에서 필요 메모리가 `memoryNeed`의 값과 같고 첫 행의 판정이 `ok`이며 참조가 `{ kind: 'gpu', model, variant: 'orig', context: 8192, concurrency: 1, region: 'all' }`이다. `model: 'qwen'`이 두 모델에 맞으면 행 없이 후보 ID 두 개를 반환한다. 모델 카탈로그가 없으면 `isError`와 `models-not-ready`다. `list_models`의 결과에 설정 파일의 이름과 레이블 문자열이 없다(카탈로그의 `name`을 `<img src=x>`로 만들어 확인한다).
- [ ] 테스트: `get_forecast`의 두 경우. `runTool('drop_table', {})`과 스키마를 통과하지 못한 입력은 `isError`이고 가짜 `series`와 `forecast`를 호출하지 않는다. 타입 2,000개인 스냅샷에서 모든 도구의 `content` 길이가 6,000자 이하이고 행이 20개 이하다. 모든 결과의 `dataAt`은 읽은 스냅샷의 `builtAt` 가운데 가장 오래된 값이다.
- [ ] 테스트(`toolData`): `series`가 만든 주소가 `/api/series`의 기존 쿼리 이름을 쓰고, 429 응답은 `rate-limited`, 404는 `not-found`, 그 밖의 오류는 `unavailable`이다. 방문자의 주소가 그 라우트의 주소별 읽기 한도에 세어진다(`buildApp`으로 확인).
- [ ] RED 확인 후 구현, `npx vitest run packages/api` 통과. `fixtures/dev-data`로 서버를 실행해 스냅샷 4개와 모델 카탈로그를 모두 파싱한 뒤의 `process.memoryUsage().rss`를 ledger에 적는다. 300MiB를 넘으면 멈추고 보고한다.

### Task 4: 설정, 방문자 통과권, 한도, 이용 현황

**Files:** Create `packages/api/src/data/visitorPass.ts`, `visitorPass.test.ts`(계획 3이 먼저 만들었으면 만들지 않는다), `packages/api/src/chat/limits.ts`, `limits.test.ts`. Modify `packages/api/src/config.ts`, `config.test.ts`, `routes/presence.ts`, `presence.test.ts`, `data/status.ts`, `routes/status.ts`, `routes/data.test.ts`, `packages/store/src/keys.ts`, `keys.test.ts`, `packages/shared/src/api.ts`.

**Interfaces (Produces):**
- `Config.chat { enabled: boolean; perVisitor: number; perAddress: number; windowSec: number; perDay: number; maxConcurrent: number; model: string; effort: 'low' | 'medium'; thinking: 'adaptive' | 'disabled'; fakeModel: boolean }`. 환경 변수와 기본값: `CHAT_ENABLED`(1), `CHAT_PER_VISITOR`(30), `CHAT_PER_ADDRESS`(90), `CHAT_WINDOW_SEC`(600), `CHAT_PER_DAY`(2000), `CHAT_MAX_CONCURRENT`(8), `CHAT_MODEL`(`global.anthropic.claude-haiku-5-5`), `CHAT_EFFORT`와 `CHAT_THINKING`(Task 1이 정한 값), `CHAT_FAKE_MODEL`(없음). `CHAT_FAKE_MODEL`은 `DEV_AUTH`와 같은 조건으로 막는다(`NODE_ENV=production`이거나 `DATA_DIR`이 없으면 `ConfigError`).
- `createVisitorPass(o: { key: Buffer; now(): number; ttlSec?: number }): { issue(visitor: string): { pass: string; exp: number }; visitorOf(pass: string | undefined): string | null }` (쿠키 키에서 용도 `visitor-pass`로 유도한 키의 HMAC, 기본 600초. 계획 3 Task 8과 같은 정의다. 파일이 이미 있으면 그대로 쓴다)
- `POST /api/presence/pass`: 200 `{ pass, exp }`, 방문자 쿠키가 없거나 유효하지 않으면 401 `{ error: 'visitor' }`, 헤더 `x-spot-monitor: 1`이 없거나 다른 사이트의 요청이면 403 `{ error: 'cross-site' }` (계획 3 Task 8과 같은 정의다. 라우트가 이미 있으면 그대로 쓴다)
- `/api/chat`은 헤더 `x-visitor-pass`의 값을 `visitorOf`로 읽은 방문자 해시로 한도를 센다. 쿠키는 읽지 않는다.
- `PK_CHAT_USAGE = 'U#chat'`, `chatUsageSk(day: string): string` (`day`는 UTC `YYYY-MM-DD`)
- `ChatUsage { enabled: boolean; day: string; questions: number; limit: number; calls: number }`, `StatusResponse.chat?: ChatUsage`
- `createChatLimits(o: { table: TableStore; chat: Config['chat']; now(): number }): { admit(visitor: string, address: string): Promise<{ ok: true; done(calls: number): Promise<void> } | { ok: false; reason: 'busy' | 'rate-limited' | 'daily-limit' | 'unavailable'; retryAfterSec: number }>; usage(): Promise<ChatUsage> }`. 확인 순서는 방문자의 진행 중인 질문과 Pod의 동시 스트림 수(`busy`), 방문자 창, 주소 창(`rate-limited`), 하루 카운터(`addToItem(PK_CHAT_USAGE, chatUsageSk(day), 'questions', 1)`의 반환값이 한도보다 크면 `daily-limit`)다. 한도에 도달한 날짜를 메모리에 기억해 그 뒤의 요청은 테이블에 쓰지 않고 거절한다. `done`은 동시 스트림 수를 되돌리고 `calls`를 더한다.

- [ ] 테스트(`config`): 기본값, 숫자가 아닌 값과 0 이하의 값은 `ConfigError`, `CHAT_EFFORT=high`는 `ConfigError`, `CHAT_FAKE_MODEL=1`은 `DATA_DIR`이 있고 `NODE_ENV`가 `production`이 아닐 때만 통과한다.
- [ ] 테스트(`visitorPass`, 파일이 이미 있으면 빠진 단언만 추가한다): 발급한 값의 `visitorOf`는 그 방문자 해시다. 601초 뒤에는 null. 한 글자를 바꾸면 null. `sm_visitor`의 값을 그대로 넣으면 null(용도가 다른 서명). 다른 키로 만든 값은 null. 빈 값과 `a.b`는 null이고 던지지 않는다.
- [ ] 테스트(`presence` 라우트, 이미 있으면 빠진 단언만 추가한다): `POST /api/presence/pass`는 유효한 방문자 쿠키로 200 `{ pass, exp }`이고 `set-cookie`가 없다. 쿠키가 없으면 401 `visitor`. `x-spot-monitor` 헤더가 없거나 `sec-fetch-site: cross-site`이면 403. 기존 `GET`과 `POST /api/presence`의 테스트는 그대로 통과한다.
- [ ] 테스트(`limits`): 한 방문자의 31번째는 `rate-limited`이고 `retryAfterSec`이 1 이상 600 이하다. 방문자를 바꿔 가며 한 주소에서 91번째는 `rate-limited`. `done` 전의 두 번째 `admit`은 `busy`이고 `done` 뒤에는 통과한다. 동시 스트림 9번째는 `busy`. 같은 테이블을 쓰는 `createChatLimits` 두 개(Pod 2개)에 `perDay: 5`로 번갈아 10번 요청하면 정확히 5번 통과한다. 한도에 도달한 뒤의 요청은 `addToItem`을 호출하지 않는다. 날짜가 바뀌면 다시 통과한다. `addToItem`이 던지면 `unavailable`이고 통과하지 않는다. `usage()`는 `questions`, `calls`, `limit`, `day`를 반환하고 항목이 없으면 0이다.
- [ ] 테스트(`status`): `/api/status`의 `chat`이 `usage()`와 같고 기존 필드가 그대로다. 테이블 읽기가 실패하면 `chat`만 빠지고 응답은 200이다.
- [ ] RED 확인 후 구현, `npx vitest run packages/api packages/store packages/shared` 통과.

### Task 5: 모델 루프와 `POST /api/chat`

**Files:** Create `packages/api/src/chat/model.ts`, `fakeModel.ts`, `loop.ts`, `loop.test.ts`, `sse.ts`, `sse.test.ts`, `packages/api/src/routes/chat.ts`, `chat.test.ts`. Modify `packages/api/src/app.ts`, `app.test.ts`.

**Interfaces (Produces):**
- `ModelParams { system: Anthropic.TextBlockParam[]; messages: Anthropic.MessageParam[]; tools: Anthropic.Tool[]; toolChoice: 'auto' | 'none' }`
- `ChatModel { stream(params: ModelParams, o: { signal: AbortSignal }): { text: AsyncIterable<string>; final(): Promise<Anthropic.Message> } }`
- `bedrockModel(o: { region: string; chat: Config['chat'] }): ChatModel` (`AnthropicBedrock`, `client.messages.stream`, `max_tokens: CHAT.maxOutputTokens`, `output_config: { effort }`, `thinking`은 설정이 `disabled`일 때만 보낸다, `timeout` 20초, `maxRetries: 1`, `temperature` 등 샘플링 값 없음)
- `fakeModel(steps?: FakeStep[]): ChatModel`, `FakeStep = { text?: string[]; tools?: Array<{ name: string; input: unknown }>; stop?: Anthropic.Message['stop_reason']; fail?: { status: number }; delayMs?: number }`. `steps`가 없으면 질문의 낱말로 정해진 대본을 선택한다(`price`와 `가격`은 `search_instances` 뒤에 답, 그 밖에는 도구 없이 답).
- `runChat(o: { request: ChatRequest; model: ChatModel; data: ToolData; address: string; now(): number; signal: AbortSignal; emit(e: ChatEvent): void }): Promise<{ calls: number }>`
- `encodeEvent(e: ChatEvent): string`(`event: <이름>\ndata: <JSON>\n\n`), `HEARTBEAT = ': hb\n\n'`
- `registerChat(api, o: { limits; pass; model: ChatModel; data: ToolData; chat: Config['chat']; now(): number })`, `AppDeps.chatModel?: ChatModel`(없으면 `chat.fakeModel`에 따라 `fakeModel()` 또는 `bedrockModel`)

루프의 규칙: `messages`는 요청의 글(글자만)로 시작한다. 호출마다 받은 `content`를 그대로 `assistant` 글로 붙이고 도구 결과를 `user` 글 하나로 붙인다. `stop_reason`이 `tool_use`일 때만 도구를 실행하고 한 호출에서 3개까지 실행하며 그 뒤의 `tool_use`는 `is_error` 결과로 답한다. 3번째 호출은 `toolChoice: 'none'`이다. 도구를 실행하기 전에 `status`(`tool`)를, 결과마다 `ref`를 보낸다(같은 참조는 한 번, 합계 6개까지). `end_turn`은 `done`(`end`), `max_tokens`는 `done`(`max_tokens`), `refusal`은 `error`(`refused`), `pause_turn`과 API 오류는 `error`(`model`)다.

- [ ] 테스트(`loop`, 가짜 모델): 도구 없는 답은 이벤트가 `delta`들과 `done`(`end`, `calls: 1`) 순서다. 도구 1개인 대본은 `status`(`tool`, `search_instances`), `ref`, `delta`, `done`(`calls: 2`, `dataAt`은 도구 결과의 값)이고 두 번째 호출의 `messages`가 첫 호출의 `content`(thinking 블록 포함)와 `tool_result`를 순서대로 갖는다. 모든 호출의 `tools`와 `system`의 JSON이 같다. 도구를 계속 호출하는 대본은 3번째 호출이 `toolChoice: 'none'`이고 `calls`는 3이다. 한 호출의 `tool_use` 4개 가운데 넷째는 실행하지 않고 `is_error` 결과를 받는다.
- [ ] 테스트(`loop`): `stop: 'refusal'`이면 그 호출의 `tool_use`를 실행하지 않고 마지막 이벤트가 `error`(`refused`)다. `max_tokens`이면 `done`(`max_tokens`)이고 도구를 실행하지 않는다. `fail: { status: 429 }`와 `{ status: 500 }`은 `error`(`model`)이고 던지지 않는다. `signal`을 중단하면 가짜 모델이 받은 `signal`도 중단되고 그 뒤로 이벤트가 없다. 요청의 글에 `tool_result`나 `system`으로 들어간 사용자 글이 없다(가짜 모델이 받은 인자로 확인).
- [ ] 테스트(`sse`): `encodeEvent`의 출력에 줄바꿈이 든 `text`가 한 `data:` 줄로 남는다(JSON). `HEARTBEAT`은 `:`로 시작한다.
- [ ] 테스트(`chat` 라우트, `buildApp`과 가짜 모델): 헤더 `x-visitor-pass`가 없거나 만료됐거나 위조된 값이면 401 `no-visitor`이고 가짜 모델을 호출하지 않으며 한도를 차감하지 않는다. `x-spot-monitor` 헤더가 없으면 403. 잘못된 본문은 400 `bad-request`, 16KiB를 넘으면 413. `CHAT_ENABLED=0`이면 503 `chat-off`. 한도 초과는 429, `retry-after`, `{ error: 'rate-limited' }` 또는 `daily-limit`. 통과하면 200이고 헤더가 `content-type: text/event-stream; charset=utf-8`, `cache-control: no-store, no-transform`, `x-accel-buffering: no`이며 `content-encoding`이 없고 다른 라우트와 같은 CSP 헤더가 있다(`reply.hijack()` 뒤에도). 본문의 첫 이벤트는 `status`(`start`)이고 가짜 모델의 `stream`이 호출되기 전에 쓰인다.
- [ ] 테스트(`chat` 라우트, 가짜 시계): 모델이 25초 걸리면 주석 줄이 2번 쓰인다. 40초를 넘으면 `error`(`timeout`)로 끝나고 타이머가 남지 않는다. 연결이 닫히면 가짜 모델의 `signal`이 중단되고 `limits`의 `done`이 호출된다. 스트림이 열린 채 `app.close()`를 호출하면 그 스트림에 `error`(`restarting`)가 쓰이고 `close()`가 1초 안에 끝난다. 끝난 뒤 같은 방문자의 다음 질문이 `busy`가 아니다.
- [ ] 테스트: 로그 기록(`logger.write`)에 질문 글자, 답 글자, 쿠키 값, 통과권 값이 없다. `bedrockModel`이 만든 요청 인자(가짜 SDK 클라이언트로 확인)에 `temperature`, `metadata`가 없고 모델 ID가 설정값이다.
- [ ] RED 확인 후 구현, `npm run check` 통과.

### Task 6: 화면 로직

**Files:** Create `packages/web/src/views/chat/chatClient.ts`, `chatClient.test.ts`, `chatStore.ts`, `chatStore.test.ts`, `chatRefs.ts`, `chatRefs.test.ts`, `packages/web/src/app/visitorPass.ts`, `visitorPass.test.ts`(계획 3이 먼저 만들었으면 만들지 않는다).

**Interfaces (Produces):**
- `createSseParser(onEvent: (e: ChatEvent) => void): { push(chunk: string): void }` (조각이 이벤트 중간에서 나뉘어도 읽는다. 주석 줄, 모르는 이벤트 이름, 잘못된 JSON은 건너뛴다)
- `askChat(request: ChatRequest, o: { signal: AbortSignal; onEvent(e: ChatEvent): void; fetchImpl?: typeof fetch }): Promise<{ ok: true } | { ok: false; reason: ChatErrorReason; retryAfterSec: number | null }>`. `POST /api/chat`에 `x-spot-monitor: 1`과 `getVisitorPass()`로 받은 `x-visitor-pass`를 쓴다. 401 `no-visitor`이면 `resetVisitorPass()` 뒤 통과권을 다시 받아 한 번만 다시 보낸다. `done`이나 `error` 없이 스트림이 끝나면 `unavailable`이다.
- `getVisitorPass(): Promise<string>`(만료 30초 전까지 메모리에 유지. `POST /api/presence/pass`가 401이면 `GET /api/presence`로 쿠키를 받은 뒤 한 번 다시 요청한다), `resetVisitorPass(): void` (`packages/web/src/app/visitorPass.ts`, 계획 3 Task 9와 같은 정의다. 파일이 이미 있으면 그대로 쓴다)
- `ChatMessage { id: string; role: 'user' | 'assistant'; text: string; refs: ChatRef[]; dataAt: number | null; state: 'streaming' | 'done' | 'cut' }`
- `CHAT_STORE_KEY = 'sm.chat'`, `loadChat(): ChatMessage[]`, `saveChat(list: ChatMessage[]): void`(40개까지, `streaming`인 글은 저장하지 않는다), `clearChat(): void`, `turnsFor(list: ChatMessage[], question: string): ChatTurn[]`(끝난 글 가운데 최근 6개, 답 하나는 1,500자까지, 합계 4,000자를 넘으면 오래된 글부터 뺀다)
- `refHref(ref: ChatRef): string | null`, `refLabel(ref: ChatRef): { key: MessageKey; vars?: Record<string, string> }`. `find`는 `DEFAULT_FIND`와 합쳐 `findToQuery`로 쓰고 `parseFind`로 다시 읽은 값의 주소다. `gpu`는 `gpuToQuery`, `type`은 `/?open=<타입>`(리전이 있으면 `region=<short>`), `forecast`는 Task 10 전까지 null이다.

- [ ] 테스트(`chatClient`): `event: delta\ndata: {"text":"가"}\n\n`을 3바이트씩 나눠 넣어도 이벤트가 1개다. `: hb`는 이벤트가 아니다. 가짜 `fetch`에서 첫 질문의 호출 순서는 `/api/presence/pass`, `/api/chat`이고 `/api/chat` 요청에 헤더 `x-visitor-pass`가 있다. `/api/chat`이 401 `no-visitor`를 한 번 반환하면 `/api/presence/pass`를 다시 호출한 뒤 `/api/chat`을 한 번만 다시 보내고, 두 번째도 401이면 다시 보내지 않고 `no-visitor`다. 통과권을 받지 못하면(`getVisitorPass`가 던지면) `/api/chat`을 호출하지 않고 `no-visitor`다. 429는 `retry-after`의 값을 `retryAfterSec`으로 반환한다. `signal`을 중단하면 `onEvent`가 더 호출되지 않고 던지지 않는다. 네트워크 오류는 `unavailable`이다.
- [ ] 테스트(`getVisitorPass`, 가짜 `fetch`, 파일이 이미 있으면 빠진 단언만 추가한다): 첫 호출은 `POST /api/presence/pass`를 헤더 `x-spot-monitor: 1`과 함께 한 번 보낸다. 만료 전의 두 번째 호출은 요청이 없다. 만료 30초 전부터는 다시 요청한다. 401이면 `GET /api/presence` 뒤 한 번만 다시 보내고 그래도 401이면 던진다.
- [ ] 테스트(`chatStore`): 저장하고 읽으면 같다. 잘못된 JSON, 배열이 아닌 값, 모르는 `role`은 빈 목록이다. 41개를 저장하면 최근 40개다. `sessionStorage.setItem`이 던져도 `saveChat`은 던지지 않는다. `turnsFor`는 `cut` 상태의 답을 넣지 않고(그 질문도 함께 뺀다) 합계가 4,000자 이하이며 마지막 글이 새 질문이다.
- [ ] 테스트(`chatRefs`): `find` 참조의 주소를 `parseFind`로 읽으면 `sel`과 조건이 참조와 같다. `sel`이 21개이면 20개까지만 쓴다. `gpu` 참조의 주소를 `parseGpu`로 읽으면 모델, 양자화, 컨텍스트가 같다. `type` 참조는 `/?open=g6.xlarge&region=icn`이다. 타입이 `../x`이거나 리전이 `zz`이면 null이다. `forecast`는 null이다.
- [ ] RED 확인 후 구현, `npx vitest run packages/web/src/views/chat` 통과.

### Task 7: 챗봇 패널

**Files:** Create `packages/web/src/views/chat/ChatPanel.tsx`, `ChatPanel.module.css`, `ChatPanel.test.tsx`, `ChatMessages.tsx`, `ChatInput.tsx`, `useChat.ts`, `useChat.test.tsx`. Modify `packages/web/src/App.tsx`, `App.test.tsx`, `components/TopBar.tsx`, `TopBar.test.tsx`, `components/icons.tsx`, `views/collect/CollectView.tsx`, `CollectView.test.tsx`, `packages/shared/src/i18n/ko.ts`, `en.ts`.

**Interfaces (Consumes):** Task 6의 함수, `useOnline`, `useMediaQuery`, `navigate`, `routeLink`, `CloseIcon`, 기존 `t()`와 시각 형식 함수.

- `useChat(lang)`: `{ messages, busy, ask(question), stop(), reset(), notice }`. `ask`는 질문과 빈 답을 추가하고 `askChat`의 이벤트로 답을 채운다. `error`이면 그 답의 글자를 지우고 상태를 `cut`으로 바꿔 사유 문구를 `notice`에 둔다. `done`(`max_tokens`)이면 글자를 두고 끊겼다는 문구를 답 아래에 붙인다.
- `TopBar`: 도구 영역에 "챗봇 열기" 버튼(아이콘과 글자, `aria-expanded`, `aria-controls`)을 추가한다. 패널이 열려 있으면 이름이 "챗봇 닫기"다.
- `App`: 패널의 열림 상태를 갖고 `sessionStorage`의 `sm.chat.open`에 둔다. 폭 1,100px 이상에서는 본문 오른쪽에 380px 컬럼으로 두고 본문이 그만큼 좁아진다. 그보다 좁으면 화면 전체를 덮는 `role="dialog"`와 `aria-modal="true"`이고 Esc와 닫기 버튼으로 닫으며 포커스가 버튼으로 돌아간다.
- `ChatPanel`: 머리줄(제목, "새 대화", 닫기), 글 목록, 입력. 글이 없으면 예시 질문 4개를 버튼으로 표시한다. 머리줄 아래 안내 한 줄: 수집한 데이터로 답하고, 질문은 답을 만들기 위해 Amazon Bedrock으로 전송되며, 대화는 이 브라우저에만 보관한다. 개인 정보를 쓰지 말라는 문장을 포함한다.
- `ChatMessages`: 질문은 오른쪽 정렬과 바탕색 한 단계, 답은 왼쪽 정렬과 바탕 없음, `white-space: pre-wrap`. 답 아래에 수집 시각(`dataAt`) 한 줄과 참조 링크(`a[data-chat-ref]`, 문구는 "표에서 보기"와 "<타입> 타입 화면")를 표시한다. 좁은 화면에서 참조 링크를 누르면 패널을 닫는다. 진행 중에는 `status`의 단계 문구("데이터 조회 중" 등)를 표시한다.
- 접근성: 글 목록에는 `aria-live`를 쓰지 않는다. 화면에 보이지 않는 `role="status"` 영역이 시작할 때 "답변 작성 중"을, `done`에서 답 전체를 한 번 읽는다.
- `ChatInput`: `textarea`(1~4줄), Enter로 전송하고 Shift+Enter는 줄바꿈이다. 한글 조합 중(`isComposing`)의 Enter는 전송하지 않는다. 450자부터 남은 글자 수를 표시하고 500자를 넘는 입력은 받지 않는다. 진행 중에는 전송 버튼이 "중지"다. 오프라인이거나 `chat-off`이면 입력을 끄고 사유를 표시한다. 429는 다시 보낼 수 있는 시각을 문구에 넣는다.
- `CollectView`: `status.chat`이 있으면 "오늘 챗봇 질문 N건 (한도 M건), 모델 호출 K회" 한 줄을 표시한다.
- 문구 키는 `chat.open`, `chat.close`, `chat.title`, `chat.new`, `chat.notice`, `chat.example.1`~`4`, `chat.placeholder`, `chat.send`, `chat.stop`, `chat.left`, `chat.status.start|tool|answer`, `chat.tool.<도구 이름>`, `chat.dataAt`, `chat.ref.table`, `chat.ref.type`, `chat.cut`, `chat.error.<사유>`, `chat.offline`, `chat.usage`다.
- 선택자: `[data-chat-open]`, `[data-chat-panel]`, `textarea[name="chat"]`, `[data-chat-msg="user|assistant"]`, `a[data-chat-ref]`, `[data-chat-error]`, `[data-chat-example]`.

- [ ] 테스트(`useChat`, 가짜 `askChat`): `delta` 3개가 답 하나로 이어진다. `ref`와 `done`의 `dataAt`이 그 답에 붙는다. `error`(`refused`)이면 답의 글자가 비고 `notice`가 `chat.error.refused`이며 다음 `turnsFor`에 그 질문과 답이 없다. `stop()`은 `signal`을 중단하고 답을 `cut`으로 둔다. `reset()`은 목록과 저장값을 비운다. 진행 중의 두 번째 `ask`는 무시한다.
- [ ] 테스트(`ChatPanel`): 예시 질문을 누르면 질문이 전송된다. 조합 중의 Enter는 전송하지 않고 조합이 끝난 Enter는 전송한다. Shift+Enter는 전송하지 않는다. 501번째 글자는 입력되지 않는다. 진행 중에는 `role="status"` 영역의 글자가 "답변 작성 중"뿐이고 `done` 뒤에 답 전체다. 오프라인에서 입력이 꺼지고 사유가 보인다. 429에서 `[data-chat-error]`가 보이고 입력한 질문이 입력란에 남는다. 참조 링크의 `href`가 `refHref`와 같다. 영어 화면에 한글이 없다. 답의 글자 `<b>x</b>`가 글자로 보인다.
- [ ] 테스트(`App`, `TopBar`, `CollectView`): 버튼을 누르면 패널이 열리고 `aria-expanded`가 true다. 다른 화면으로 이동해도 패널과 대화가 남는다. 좁은 화면에서 Esc로 닫히고 포커스가 버튼에 있다. `status.chat`이 없으면 이용 현황 줄이 없다.
- [ ] RED 확인 후 구현, `npm run check`, `npm run e2e` 통과.

### Task 8: 개발 데이터, e2e, 서비스 워커, 매니페스트, 배포 후 검증

**Files:** Create `packages/web/e2e/chat.spec.ts`. Modify `packages/web/playwright.config.ts`, `packages/web/e2e/a11y.spec.ts`, `packages/web/src/pwa/swConfig.test.ts`, `scripts/make-dev-data.mjs`, `infra/k8s/api.yaml`, `scripts/infra.test.mjs`, `scripts/verify-lib.mjs`, `verify-lib.test.mjs`, `verify-live.mjs`.

- [ ] `playwright.config.ts`의 서버 환경 변수에 `CHAT_FAKE_MODEL=1`을 추가한다. `make-dev-data.mjs`는 `table.json`에 오늘의 이용 현황 항목(질문 3건, 호출 5회)을 추가한다.
- [ ] e2e `chat.spec.ts`: 버튼으로 패널을 열고 "서울 최저 가격"을 보내면 답과 참조 링크가 보이고, 링크를 누르면 `/find`가 열리며 선택된 행이 있다. 다른 화면으로 이동해도 대화가 남고 새로 고침 뒤에도 남는다. "새 대화"로 비운다. 360x800에서 패널이 화면 전체이고 가로로 넘치지 않으며 Esc로 닫힌다. 오프라인으로 바꾸면 입력이 꺼진다. 네트워크 기록에 `/api/chat` 응답이 `text/event-stream`이다. `a11y.spec.ts`에 패널이 열린 상태를 밝은 테마와 어두운 테마로 추가한다.
- [ ] `swConfig.test.ts`: 런타임 캐시 규칙 가운데 `/api/chat`과 `/api/presence/pass`에 맞는 것이 없다. `swConfig.ts`는 바꾸지 않는다.
- [ ] `api.yaml`에 `CHAT_PER_VISITOR`, `CHAT_PER_ADDRESS`, `CHAT_PER_DAY`, `CHAT_EFFORT`, `CHAT_THINKING`을 값과 함께 추가하고 `infra.test.mjs`에 그 이름들이 있고 `CHAT_FAKE_MODEL`이 없다는 단언을 추가한다.
- [ ] `verify-lib.mjs`에 `chatProblems(runs: Array<{ firstEventMs: number; firstTextMs: number | null; events: string[] }>): string[]`를 추가한다. 테스트: 첫 이벤트의 중앙값이 300ms를 넘으면 문제 1개, 첫 글자의 중앙값이 2,500ms를 넘으면 문제 1개, `done`이 없는 실행이나 `ref`가 하나도 없는 실행은 문제다. 3건 모두 목표 안이면 빈 배열이다.
- [ ] `verify-live.mjs`에 확인 2개를 추가한다. (1) `/api/status`의 `chat.enabled`가 true이고 `limit`이 설정값이다. (2) 방문자 쿠키와 통과권을 받은 뒤 도구 1개가 필요한 질문 3건을 순서대로 보내 `chatProblems`가 비어 있다. `--no-chat`이면 (2)를 건너뛰고 그 사실을 출력한다. 브라우저 확인에 패널이 열리는지를 추가한다(질문은 보내지 않는다).
- [ ] `npm run check`, `npm run e2e` 통과.

### Task 9: 리뷰, 수정, 배포, 확인

- [ ] 새 리뷰어 한 명의 전체 리뷰와 수정 한 번. Review Focus 5개와 공유 파일의 변경이 추가뿐인지를 본다.
- [ ] 배포 전 노드 배치 확인(Pod가 프라이빗 서브넷의 노드에 있는지), 백필 Job 없음 확인, `scripts/deploy.sh image`, `scripts/deploy.sh manifests --dry-run`, `scripts/deploy.sh manifests`, 배포 후 노드 배치 확인. 계획 3이나 차트 보강 계획이 같은 작업 트리에 있으면 어느 계획의 변경이 이미지에 들어가는지 메인 세션이 정한 뒤에 실행한다.
- [ ] API Pod 안에서 `node scripts/bedrock-check.mjs --runs 1`로 Pod 역할의 Haiku 호출을 확인한다. 실패하면 여기서 멈추고 보고한다.
- [ ] `node scripts/verify-live.mjs` 통과. 첫 이벤트와 첫 글자의 중앙값, 질문 3건의 `calls`를 ledger에 적는다. 실패하면 매니페스트의 `CHAT_ENABLED`를 `0`으로 설정해 챗봇만 끄거나, 다른 화면에도 문제가 있으면 이 계획의 배포 직전에 동작하던 이미지(배포 전에 `scripts/deploy.sh status`로 확인해 ledger에 적는다. 계획 2b가 먼저 배포되지 않았다면 계획 2의 `ee8688755e18`이고 `d1d8943f07be`보다 오래된 이미지로는 되돌리지 않는다)와 이전 매니페스트로 되돌린다.
- [ ] 배포 1시간 뒤 `/api/status`의 `chat`과 API Pod의 메모리 사용량, 재시작 횟수를 확인해 ledger에 적는다.

### Task 10: 계획 3과 연결

계획 3이 병합된 뒤에 실행한다. 그 전에는 시작하지 않는다.

**Files:** Modify `packages/api/src/chat/tools.ts`, `tools.test.ts`, `toolData.ts`, `packages/api/src/app.ts`, `packages/web/src/views/chat/chatRefs.ts`, `chatRefs.test.ts`, `packages/shared/src/i18n/ko.ts`, `en.ts`.

**Interfaces (Consumes):** 계획 3의 `ForecastSummary`(`packages/shared/src/forecast.ts`), `readForecast`(`packages/api/src/data/forecast.ts`), 예측 화면의 주소.

- [ ] `ForecastLookup`의 반환 타입을 `ForecastSummary | null`로 좁히고 `app.ts`에서 `readForecast`를 주입한다.
- [ ] 테스트: 예측이 있으면 결과가 계획 3의 요약 값, 만든 시각, `estimate: true`를 갖고 6,000자 이하다. 없으면 `not-run`과 `forecast` 참조다. 조회가 던지면 `isError`이고 던지지 않는다. `refHref`의 `forecast`는 계획 3의 예측 화면 주소이고 문구는 `chat.ref.forecast`("예측 실행")다. 챗봇은 Sonnet을 호출하지 않는다(가짜 조회 함수만 호출된다).
- [ ] `RULES`에 예측 문장이 이미 있으므로 바꾸지 않는다(캐시되는 앞부분을 유지한다). `npm run check`, `npm run e2e` 통과. 배포는 계획 3의 배포와 함께 하거나 새 승인을 받는다.
