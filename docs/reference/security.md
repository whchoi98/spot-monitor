# Security / 보안 구현 상세

<a href="#english"><img src="https://img.shields.io/badge/lang-English-blue.svg" alt="English"></a>
<a href="#korean"><img src="https://img.shields.io/badge/lang-한국어-red.svg" alt="Korean"></a>

---

<a id="english"></a>

# English

### 1. Overview
The site is open to anyone, so every route is written for an unknown visitor. The layer keeps the load balancer private, gives each kind of Pod only the rights it needs, limits what costs money, and keeps identifiers out of a public repository.

### 2. Components
| Component | Path | Purpose |
|---|---|---|
| Security headers | `packages/api/src/plugins/headers.ts` | Content security policy and related headers on every answer |
| Request limit | `packages/api/src/plugins/rateLimit.ts` | Limit per address, with the address read from the trusted end of the header |
| Visitor pass | `packages/api/src/data/visitorPass.ts` | Short-lived signed value for routes that count by visitor |
| Sign-in | `packages/api/src/auth.ts` | Cognito sign-in, used when `ACCESS` is `login` |
| Model limits | `packages/api/src/chat/limits.ts` | Limits of the chat; those of the explanations are in `packages/forecast/src/limits.ts` |
| Roles and secrets | `infra/core.yaml` | Pod Identity roles, cookie key, secret between CloudFront and the load balancer |
| Identifier check | `scripts/check-identifiers.sh` | Finds account IDs, VPC resource IDs, CloudFront addresses and Cognito IDs in the repository |

### 3. Key Decisions
- Internal load balancer behind a CloudFront VPC origin -- nobody can go around CloudFront, and the load balancer also refuses requests without a secret header.
- One role for each kind of Pod -- the API can read data and call the model but cannot write a snapshot, and the GPU server can read only the model bucket.
- A pass instead of a wider cookie -- the visitor cookie stays on one path, and other routes get a signed value that ends after ten minutes.
- Count before a call and refuse when the count fails -- a broken counter must not become free use of a paid model.
- Log no question, answer, cookie or pass -- a public site should not keep what visitors write.

### 4. Code Pointers
- `packages/api/src/plugins/headers.ts` -- the policy and its exceptions
- `packages/api/src/plugins/rateLimit.ts` -- how the address of a visitor is found behind two proxies
- `packages/api/src/data/visitorPass.ts` -- format and lifetime of the pass
- `packages/api/src/routes/forecast.ts` -- origin, pass and limit checks of a paid request
- `infra/core.yaml` -- what each role may do
- `infra/k8s/chronos.yaml` -- NetworkPolicy of the GPU server

### 5. Cross-references
- Related modules: `packages/api`, `packages/forecast`, `infra`
- Related ADRs: none yet
- Related runbooks: none yet

---

<a id="korean"></a>

# 한국어

### 1. 개요
누구나 접속하는 사이트이므로 모든 라우트는 알 수 없는 방문자를 기준으로 작성합니다. 이 계층은 로드 밸런서를 비공개로 유지하고, Pod 종류마다 필요한 권한만 부여하고, 비용이 드는 기능에 한도를 적용하고, 공개 저장소에 식별자가 들어가지 않게 합니다.

### 2. 구성요소
| 구성요소 | 경로 | 목적 |
|---|---|---|
| 보안 헤더 | `packages/api/src/plugins/headers.ts` | 모든 응답에 content security policy와 관련 헤더를 추가합니다 |
| 요청 한도 | `packages/api/src/plugins/rateLimit.ts` | 주소별 한도이며 헤더에서 신뢰할 수 있는 쪽의 주소를 읽습니다 |
| 방문자 패스 | `packages/api/src/data/visitorPass.ts` | 방문자별로 집계하는 라우트에 쓰는 짧은 수명의 서명 값입니다 |
| 로그인 | `packages/api/src/auth.ts` | `ACCESS`가 `login`일 때 사용하는 Cognito 로그인입니다 |
| 모델 한도 | `packages/api/src/chat/limits.ts` | 챗봇의 한도이며 설명의 한도는 `packages/forecast/src/limits.ts`에 있습니다 |
| 역할과 비밀값 | `infra/core.yaml` | Pod Identity 역할, 쿠키 키, CloudFront와 로드 밸런서 사이의 비밀값 |
| 식별자 검사 | `scripts/check-identifiers.sh` | 저장소에서 계정 ID, VPC 자원 ID, CloudFront 주소, Cognito ID를 찾습니다 |

### 3. 주요 결정
- CloudFront VPC origin 뒤에 내부 로드 밸런서를 배치 -- CloudFront를 우회할 수 없고 로드 밸런서는 비밀 헤더가 없는 요청도 거절합니다.
- Pod 종류마다 역할 하나 -- API는 데이터를 읽고 모델을 호출하지만 스냅샷을 쓸 수 없고, GPU 서버는 모델 버킷만 읽습니다.
- 쿠키의 범위를 넓히는 대신 패스를 사용 -- 방문자 쿠키는 한 경로에만 전송되고 다른 라우트는 10분 뒤 만료되는 서명 값을 받습니다.
- 호출 전에 집계하고 집계에 실패하면 거절 -- 집계 오류 때문에 유료 모델을 제한 없이 쓰는 일이 없어야 합니다.
- 질문, 답변, 쿠키, 패스를 로그에 남기지 않음 -- 공개 사이트가 방문자가 쓴 내용을 보관하지 않게 합니다.

### 4. 코드 포인터
- `packages/api/src/plugins/headers.ts` -- 정책과 예외
- `packages/api/src/plugins/rateLimit.ts` -- 프록시 두 단계 뒤에서 방문자 주소를 찾는 방법
- `packages/api/src/data/visitorPass.ts` -- 패스의 형식과 수명
- `packages/api/src/routes/forecast.ts` -- 비용이 드는 요청의 출처, 패스, 한도 검사
- `infra/core.yaml` -- 역할별 권한
- `infra/k8s/chronos.yaml` -- GPU 서버의 NetworkPolicy

### 5. 상호 참조
- 관련 모듈: `packages/api`, `packages/forecast`, `infra`
- 관련 ADR: 아직 없음
- 관련 런북: 아직 없음
