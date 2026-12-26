# Agent · LLM / Agent · LLM 구현 상세

<a href="#english"><img src="https://img.shields.io/badge/lang-English-blue.svg" alt="English"></a>
<a href="#korean"><img src="https://img.shields.io/badge/lang-한국어-red.svg" alt="Korean"></a>

---

<a id="english"></a>

# English

### 1. Overview
Three models with separate jobs. Chronos-3 makes the forecast numbers, Claude Sonnet 5.6 explains a stored forecast in words, and Claude Haiku 5.5 answers questions in the chat with values it looks up through fixed tools.

### 2. Components
| Component | Path | Purpose |
|---|---|---|
| Chat loop | `packages/api/src/chat/loop.ts` | Up to three model calls with tool calls between them, streamed to the visitor |
| Tools | `packages/api/src/chat/toolDefs.ts` | Seven tool definitions and the schemas that check their input |
| Rules | `packages/api/src/chat/prompt.ts` | Fixed rules and the part that changes with each request |
| Explanations | `packages/forecast/src/explain.ts` | Request, checks and stored form of an explanation |
| Forecast job | `packages/collector/src/jobs/forecast.ts` | Reads the series, asks the GPU server, stores numbers and errors |
| Model server | `serving/chronos/server.py` | HTTP server of Chronos-3 |

### 3. Key Decisions
- Numbers from Chronos-3, words from Claude -- a language model makes no forecast value, so every number on screen can be compared with what happened.
- Tools over the same functions as the screens, and no free query -- a row the chat names is the row the screen shows.
- Always compare with simple forecasts and show the result -- visitors can see when the model is no better than repeating the last value.
- Nothing that changes in the first block of the prompt -- the rules and tools can stay in the prompt cache, so they are not paid for in full on every call.

### 4. Code Pointers
- `packages/api/src/chat/loop.ts` -- the loop and its stop conditions
- `packages/api/src/chat/tools.ts` -- what each tool reads
- `packages/api/src/chat/fakeModel.ts` -- scripted model for local runs and screen tests
- `packages/forecast/src/explain.ts` -- model, prompt and checks of an explanation
- `packages/collector/src/forecast/evaluate.ts` -- how the errors are measured
- `serving/chronos/contract/predict-request.json` -- example request shared by both sides
- `scripts/chat-measure.mjs` -- measurement of the chat model settings

### 5. Cross-references
- Related modules: `packages/api`, `packages/forecast`, `packages/collector`, `serving/chronos`
- Related ADRs: none yet
- Related runbooks: none yet

---

<a id="korean"></a>

# 한국어

### 1. 개요
모델 세 개가 역할을 나눠 맡습니다. Chronos-3는 예측 숫자를 만들고, Claude Sonnet 5.6은 저장된 예측을 글로 설명하고, Claude Haiku 5.5는 정해진 도구로 조회한 값으로 챗봇의 질문에 답합니다.

### 2. 구성요소
| 구성요소 | 경로 | 목적 |
|---|---|---|
| 챗봇 처리 | `packages/api/src/chat/loop.ts` | 도구 호출을 사이에 두고 모델을 최대 세 번 호출하며 답변을 스트리밍합니다 |
| 도구 | `packages/api/src/chat/toolDefs.ts` | 도구 정의 일곱 개와 입력을 검사하는 스키마입니다 |
| 규칙 | `packages/api/src/chat/prompt.ts` | 고정된 규칙과 요청마다 바뀌는 부분입니다 |
| 설명 | `packages/forecast/src/explain.ts` | 설명의 요청, 검사, 저장 형식을 처리합니다 |
| 예측 작업 | `packages/collector/src/jobs/forecast.ts` | 시계열을 읽어 GPU 서버에 요청하고 숫자와 오차를 저장합니다 |
| 모델 서버 | `serving/chronos/server.py` | Chronos-3의 HTTP 서버입니다 |

### 3. 주요 결정
- 숫자는 Chronos-3, 글은 Claude가 담당 -- 언어 모델이 예측값을 만들지 않으므로 화면의 모든 숫자를 실제 값과 비교할 수 있습니다.
- 자유로운 질의 대신 화면과 같은 함수를 쓰는 도구를 제공 -- 챗봇이 말하는 행이 화면에 보이는 행과 같습니다.
- 단순 예측과 항상 비교하고 결과를 표시 -- 모델이 마지막 값을 반복하는 방법보다 낫지 않은 경우도 방문자가 확인할 수 있습니다.
- 프롬프트의 첫 블록에는 바뀌는 내용을 두지 않음 -- 규칙과 도구가 프롬프트 캐시에 남을 수 있어 호출마다 전체 비용을 내지 않습니다.

### 4. 코드 포인터
- `packages/api/src/chat/loop.ts` -- 호출 반복과 종료 조건
- `packages/api/src/chat/tools.ts` -- 도구별로 읽는 데이터
- `packages/api/src/chat/fakeModel.ts` -- 로컬 실행과 화면 테스트에 쓰는 대체 모델
- `packages/forecast/src/explain.ts` -- 설명의 모델, 프롬프트, 검사
- `packages/collector/src/forecast/evaluate.ts` -- 오차를 측정하는 방법
- `serving/chronos/contract/predict-request.json` -- 양쪽이 함께 쓰는 요청 예시
- `scripts/chat-measure.mjs` -- 챗봇 모델 설정의 측정 스크립트

### 5. 상호 참조
- 관련 모듈: `packages/api`, `packages/forecast`, `packages/collector`, `serving/chronos`
- 관련 ADR: 아직 없음
- 관련 런북: 아직 없음
