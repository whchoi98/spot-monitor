# UI / UI 구현 상세

<a href="#english"><img src="https://img.shields.io/badge/lang-English-blue.svg" alt="English"></a>
<a href="#korean"><img src="https://img.shields.io/badge/lang-한국어-red.svg" alt="Korean"></a>

---

<a id="english"></a>

# English

### 1. Overview
Design tokens, a small set of shared components and the texts in two languages. Color is kept for data and state, and one accent color marks what is selected or can be used.

### 2. Components
| Component | Path | Purpose |
|---|---|---|
| Design tokens | `packages/web/src/styles/tokens.css` | Colors of both themes, type sizes, spacing |
| Base styles | `packages/web/src/styles/base.css` | Fonts and element defaults |
| Shared components | `packages/web/src/components` | Panel, segmented control, gauge, search box, status bar and others |
| Chart colors | `packages/web/src/app/chartTheme.ts` | The token colors in the form the chart library takes |
| Texts | `packages/shared/src/i18n` | Korean and English messages with placeholders |

### 3. Key Decisions
- Components read tokens and no other color -- both themes change in one file, and a test can check every contrast.
- CSS Modules instead of a UI library -- the screens are dense tables and charts, and a library brings its own look and its own weight.
- Texts live in the shared package -- the chat and the screens use the same words for the same value, and a test holds the wording rules.

### 4. Code Pointers
- `packages/web/src/styles/tokens.css` -- the tokens and what each is for
- `packages/web/src/styles/tokens.test.ts` -- contrast rules
- `packages/web/src/components/Panel.tsx` -- the frame most content sits in
- `packages/shared/src/i18n/ko.ts` -- Korean messages
- `packages/shared/src/i18n/i18n.test.ts` -- key, placeholder and wording rules
- `packages/web/e2e/a11y.spec.ts` -- accessibility checks of the screens

### 5. Cross-references
- Related modules: `packages/web`, `packages/shared`
- Related ADRs: none yet
- Related runbooks: none yet

---

<a id="korean"></a>

# 한국어

### 1. 개요
디자인 토큰, 적은 수의 공용 컴포넌트, 두 언어의 문구로 구성됩니다. 색은 데이터와 상태를 나타낼 때만 쓰고 강조색 하나로 선택한 항목과 조작할 수 있는 항목을 표시합니다.

### 2. 구성요소
| 구성요소 | 경로 | 목적 |
|---|---|---|
| 디자인 토큰 | `packages/web/src/styles/tokens.css` | 두 테마의 색, 글자 크기, 간격 |
| 기본 스타일 | `packages/web/src/styles/base.css` | 글꼴과 요소의 기본 스타일 |
| 공용 컴포넌트 | `packages/web/src/components` | 패널, 선택 버튼, 게이지, 검색 상자, 상태 막대 등 |
| 그래프 색 | `packages/web/src/app/chartTheme.ts` | 토큰의 색을 그래프 라이브러리 형식으로 전달합니다 |
| 문구 | `packages/shared/src/i18n` | 자리 표시자가 있는 한국어와 영어 문구 |

### 3. 주요 결정
- 컴포넌트는 토큰의 색만 사용 -- 두 테마를 파일 하나에서 바꾸고 모든 대비를 테스트로 확인할 수 있습니다.
- UI 라이브러리 대신 CSS Modules 사용 -- 화면이 조밀한 표와 그래프 중심이라 라이브러리의 고유한 모양과 용량이 부담이 됩니다.
- 문구를 공용 패키지에 보관 -- 챗봇과 화면이 같은 값을 같은 말로 부르고 테스트가 문구 규칙을 확인합니다.

### 4. 코드 포인터
- `packages/web/src/styles/tokens.css` -- 토큰과 용도
- `packages/web/src/styles/tokens.test.ts` -- 대비 규칙
- `packages/web/src/components/Panel.tsx` -- 대부분의 내용을 감싸는 틀
- `packages/shared/src/i18n/ko.ts` -- 한국어 문구
- `packages/shared/src/i18n/i18n.test.ts` -- 키, 자리 표시자, 문구 규칙
- `packages/web/e2e/a11y.spec.ts` -- 화면의 접근성 검사

### 5. 상호 참조
- 관련 모듈: `packages/web`, `packages/shared`
- 관련 ADR: 아직 없음
- 관련 런북: 아직 없음
