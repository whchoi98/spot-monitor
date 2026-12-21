# Spot Monitor 계획 2: GPU와 모델 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 오픈웨이트 모델과 양자화를 선택하면 그 모델을 서빙할 수 있는 GPU 인스턴스 타입을 Spot 현황과 함께 보여 주는 "GPU와 모델" 화면을 추가한다.

**Architecture:** 수집 CronJob `models`가 하루 한 번 Hugging Face API에서 파라미터 수, 파일 크기, 모델 구조 값을 읽어 S3의 모델 카탈로그(`catalog/models.json.gz`)를 쓴다. API는 그 객체를 기존 객체 캐시로 전달한다(`GET /api/catalog/models`). 적합성 계산은 `shared`의 함수이고 화면이 브라우저에서 계산한다. 계획 4의 챗봇 도구가 같은 함수를 쓴다. 스택 변경은 없다. 수집 역할은 버킷 쓰기 권한을, API 역할은 버킷 읽기 권한을 이미 갖고 있다.

**Tech Stack:** 기존과 같다(TypeScript 7, Vitest 5, zod 4, fastify 5, React 19, ztd-charts 0.14.0, CSS Modules, Playwright, axe). 새 의존성 없음.

**Spec:** `docs/superpowers/specs/2026-12-19-spot-monitor-design.md`의 5.4, 6.3, 5.1의 placement score 우선순위. 화면 언어는 `docs/superpowers/specs/2026-12-19-spot-monitor-stock-dashboard-ui-design.md`, 공개 방식과 보호 장치는 `docs/superpowers/specs/2026-12-20-spot-monitor-finder-public-design.md`를 따른다.

## 범위와 전제

**2026-12-20에 확인한 사실** (개발 서버에서 토큰 없이 호출).

- `GET https://huggingface.co/api/models/<repo>?blobs=true`는 `safetensors.parameters`(자료형별 파라미터 수), `safetensors.total`, `siblings[].rfilename`과 `size`, `gated`(`false`, `"auto"`, `"manual"`)를 반환한다. GGUF 저장소는 `gguf.total`과 `gguf.context_length`를 반환한다. `blobs=true`가 없으면 `size`가 없다.
- 모델 구조 값은 이 응답에 없다. `https://huggingface.co/<repo>/resolve/main/config.json`의 `num_hidden_layers`, `num_attention_heads`, `num_key_value_heads`, `hidden_size`, `max_position_embeddings`에서 읽는다. `head_dim`은 없는 모델이 있다.
- 접근 제한(gated) 저장소도 모델 API는 200으로 파라미터 수와 파일 크기를 반환하고 `config.json`만 401이다. 없는 저장소의 모델 API도 401이다(404가 아니다).
- `GET /api/models?filter=base_model:quantized:<repo>&sort=downloads&direction=-1`은 그 모델의 양자화 저장소를 다운로드순으로 반환한다.
- `safetensors.totalFileSize`는 `.safetensors` 파일 크기의 합과 다르다(Qwen2.5-7B-Instruct에서 15,231,299,640과 15,231,271,888). 크기는 파일 크기의 합을 쓴다.
- 클러스터의 scores Job은 리전마다 구성 10개(합계 40개)를 수집하고 있다. 새 구성을 더 받는지는 계획 1의 다음 날 확인(2026-12-20T15:35Z 이후)에서 정해진다.

**설계 문서와 다르게 정한 것.** 사용자 확인이 필요한 항목이다.

1. 모델 목록 파일은 `packages/collector/src/config/models.json`이다. 계획 1의 표는 `config/models.yaml`이라고 썼지만 저장소가 `regions.json`을 쓰고 수집기에 YAML 파서 의존성이 없다.
2. 조회에 실패한 저장소는 이전 수집 값이 7일 이내이면 그 값을 유지하고 수집 시각을 그대로 표시한다. 7일을 넘으면 설계대로 제외한다. 설계대로 바로 제외하면 일시적인 오류 하루 동안 모델이 화면에서 사라진다.
3. 접근 제한 저장소도 목록에 둔다. 토큰은 쓰지 않는다. 구조 값을 읽지 못하므로 설계의 대체식(파일 크기의 20%)으로 계산하고 화면에 그 사실을 표시한다.
4. 모델 선택은 검색 입력이 아니라 `select`다. 약 30개는 `select`의 글자 입력으로 찾는다.
5. CPU 추론 후보는 표가 아니라 개수와 조건 검색 링크로 표시한다.

**설계가 정하지 않아 이 계획이 정한 것.**

- 여유는 `1 - 필요 메모리 ÷ GPU 메모리 합계`다. "GPU N개에 분산"의 N은 필요 메모리가 GPU N개 메모리의 90% 안에 들어가는 가장 작은 수다.
- 양자화 형식과 GPU 세대의 호환 규칙은 기록하지 않는다. 화면에 "호환 여부는 확인하지 않음"이라고 표시한다.
- "가격과 GPU 메모리" 차트 하나를 ztd-charts `ScatterChart`로 둔다(`refLines.y`가 필요 메모리).
- `/api/catalog/models`는 로그인 없이 응답하고 주소별 요청 한도를 적용한다(계획 1c).

**범위 밖.** 이미 수집 중인 placement score 구성의 교체, 타입 화면에서 모델을 거꾸로 찾는 기능, 호환 규칙, Hugging Face 토큰, 챗봇 도구(계획 4).

## Global Constraints

- 계획 1, 1b, 1c의 Global Constraints가 그대로 적용된다(리전 코드는 `regions.json`에서만, 클러스터는 네임스페이스 `spot-monitor` 안에서 추가만, 모든 kubectl 명령에 `--context icn-eks-01`, 식별자는 저장소에 넣지 않는다, 차트는 ztd-charts만, 알약 배지와 측면 강조 막대와 그라데이션과 이모지 없음, 값 없음은 `-`와 사유, 코드 상자는 `CodeWindow`).
- 승인 범위는 `scripts/deploy.sh image`, `scripts/deploy.sh manifests`(CronJob `spot-monitor-models` 추가), 그 CronJob의 첫 실행 Job 하나의 생성과 삭제다. `deploy.sh core|edge`, 새 AWS 리소스, 비용 상한 변경은 하지 않는다.
- 커밋하지 않는다(사용자가 요청할 때만). 브랜치는 `feat/gpu-models`다. ledger는 `.superpowers/sdd/2026-12-20-spot-monitor-plan-2-gpu-models/progress.md`에 직접 쓰고 리뷰 범위는 `git diff HEAD`와 새 파일이다.
- 모든 변경은 실패하는 테스트를 먼저 쓰고 실패를 확인한 뒤 구현한다. 각 Task는 `npm run check` 종료 코드 0으로 끝낸다. Task 7부터는 `npm run e2e`도 통과해야 한다.
- 문구는 `packages/shared/src/i18n/{ko,en}.ts`에 같은 키로 넣는다. 판정과 필요 메모리에는 항상 "추정"을 붙인다. 화면 문구는 "오픈웨이트", "양자화", "선택"을 쓴다.
- Hugging Face에서 온 텍스트는 저장하지 않는다. 카탈로그에는 저장소 ID, 숫자, 이 저장소의 설정 파일에 쓴 이름과 레이블만 넣는다. fixture는 읽는 필드만 남긴다.
- 숫자: 모델 40개 이하, 컨텍스트 기본 8,192(256~1,048,576), 동시 요청 기본 1(1~64), 파일 여유 10%(`ceil(파일 ÷ 10)`), 구조 값이 없을 때 20%(`ceil(파일 ÷ 5)`), 사용 가능 비율 90%(`필요 x 10 <= 합계 x 9`로 정수 비교), 직접 입력 파라미터 0.01~2,000(십억), 비트 1~64, GGUF 기본 양자화 `Q4_K_M`, `Q5_K_M`, `Q6_K`, `Q8_0`, 요청 간격 200ms, 요청 제한 시간 30초, 이전 값 유지 7일, 카탈로그 오래됨 표시 3일, CronJob `50 3 * * *`와 제한 시간 600초.

## Review Focus

1. Hugging Face 응답에 값이 없는 경우(`safetensors` 없음, `size` 없음, 나뉜 파일, `config.json` 401, 없는 저장소 401, 429와 시간 초과): 크기가 `NaN`이나 0인 버전을 만들지 않는다. 그 저장소는 이전 값을 유지하거나 제외하고 나머지 모델은 수집한다. (Task 3)
2. GPU 사양이 불완전한 타입: `memMiBTotal`이나 `count`가 0이면 판정은 `-`와 사유이고 "가능"이나 "불가"로 계산하지 않는다. 개수 x 개당 메모리가 합계와 다르면 합계로 판정하고 GPU 수는 `-`다. (Task 2, 6)
3. 주소의 잘못된 값(없는 모델, 다른 모델의 양자화, `ctx=0`, `ctx=1e9`, `conc=0`, `params=-1`, `bits=0`, `view=zz`, `region=zz`): 기본값으로 읽고 화면이 멈추지 않는다. (Task 6, 7)
4. 모델 카탈로그가 없거나(503) 3일 넘게 오래됐거나 한 리전의 스냅샷이 없는 경우: 사유를 표시하고 직접 입력은 동작한다. 가격이 없는 리전 칸은 `-`이고 판정은 그대로 보인다. (Task 6, 7)
5. 모델 카탈로그 객체가 없을 때의 scores 작업: 구성 순서가 지금과 같고 실행이 실패하지 않는다. 카탈로그가 있어도 이미 수집 중인 구성은 그대로 요청한다. (Task 4)

---

### Task 1: 모델 목록과 Hugging Face fixture

**Files:** Create `packages/collector/src/config/models.json`, `packages/collector/src/modelConfig.ts`, `modelConfig.test.ts`, `fixtures/hf/Qwen__Qwen2.5-7B-Instruct.model.json`, `fixtures/hf/Qwen__Qwen2.5-7B-Instruct.config.json`, `fixtures/hf/bartowski__Qwen2.5-7B-Instruct-GGUF.model.json`, `fixtures/hf/google__gemma-2-9b-it.model.json`.

**Interfaces (Produces):**
- `models.json`: `{ "ggufQuants": string[], "models": Array<{ "repo": string, "name": string, "quantized"?: Array<{ "id": string, "label": string, "repo": string }>, "gguf"?: { "repo": string, "quants"?: string[] } }> }`
- `MODEL_CONFIG: ModelConfig`(zod로 읽은 값), `parseModelConfig(raw: unknown): ModelConfig`. 규칙: `repo`는 `^[A-Za-z0-9][A-Za-z0-9._-]*/[A-Za-z0-9._-]+$`, `name`과 `label`은 1~40자이고 `<`, `>`, `&`가 없다, `id`는 `^[a-z0-9-]{1,24}$`이고 `orig`와 `gguf-`로 시작하는 값은 쓰지 못한다, 양자화 이름은 `^[A-Za-z0-9_]{2,12}$`, 모델 1~40개, `repo` 중복 없음.

- [ ] fixture 3개와 `config.json` 1개를 기록한다. 모델 응답은 `id`, `gated`, `safetensors.parameters`, `safetensors.total`, `gguf.total`, `gguf.context_length`, `siblings[].rfilename`, `siblings[].size`만 남긴다. `config.json`은 위 구조 필드 5개와 `model_type`만 남긴다.
- [ ] 테스트: 저장소의 `models.json`이 규칙을 통과한다. 중복 `repo`, 41개, `id: "orig"`, `label: "<b>"`, 잘못된 `repo`는 각각 오류다.
- [ ] 목록을 채운다. 먼저 사용자의 랩 모델(Gemma 4, Qwen3.8, DeepSeek-V4.1-Flash, Muse Glimmer 1.5, Amazon Ergo)의 저장소를 모델 API로 확인해 200인 것을 넣는다. 나머지는 `GET /api/models?pipeline_tag=text-generation&sort=downloads&direction=-1&limit=100`에서 `safetensors.total`이 10억 이상인 모델을 다운로드순으로 합계 30개까지 넣는다. 모델마다 `filter=base_model:quantized:<repo>`의 상위에서 GGUF 저장소 1개와 그 밖의 양자화 저장소를 3개까지 넣는다. 넣은 저장소와 넣지 못한 랩 모델을 ledger에 적는다.
- [ ] `npx vitest run packages/collector` 통과.

### Task 2: 모델 타입과 적합성 계산

**Files:** Create `packages/shared/src/models.ts`, `packages/shared/src/fit.ts`, `fit.test.ts`. Modify `packages/shared/src/index.ts`, `i18n/ko.ts`, `i18n/en.ts`.

**Interfaces (Produces):**
- `ModelArch { layers: number; kvHeads: number; headDim: number; maxContext: number | null }`
- `ModelVariant { id: string; label: string; format: 'safetensors' | 'gguf'; repo: string; bytes: number; bitsPerParam: number | null }` (`id`는 기본 저장소 `orig`, 양자화 저장소는 설정의 `id`, GGUF는 `gguf-<소문자 양자화 이름>`)
- `ModelEntry { id: string; name: string; params: number | null; arch: ModelArch | null; gated: boolean; fetchedAt: number; variants: ModelVariant[] }`
- `ModelCatalog { builtAt: number; models: ModelEntry[]; skipped: Array<{ repo: string; reason: 'not-found' | 'no-weights' | 'error' }> }`
- `FIT = { defaultContext: 8192, minContext: 256, maxContext: 1_048_576, defaultConcurrency: 1, maxConcurrency: 64 } as const`
- `FitInput { bytes: number; arch: Pick<ModelArch, 'layers' | 'kvHeads' | 'headDim'> | null; context: number; concurrency: number }`
- `Need { fileBytes: number; overheadBytes: number; kvBytes: number; kvKind: 'arch' | 'share'; totalBytes: number }`, `memoryNeed(input: FitInput): Need`
- `Fit { verdict: 'ok' | 'tight' | 'no'; headroom: number; gpus: number | null }`, `fitGpu(need: Need, gpu: Pick<GpuSpec, 'count' | 'memMiBEach' | 'memMiBTotal'>): Fit | null` (합계나 개수가 0 이하이면 null. `gpus`는 `ok`에서 필요 메모리가 90% 안에 들어가는 가장 작은 GPU 수, `tight`에서 파일이 들어가는 가장 작은 수, `no`에서 null)
- `fitsCpu(need: Need, memMiB: number): boolean`, `customBytes(paramsBillion: number, bits: number): number`, `formatGiBytes(bytes: number): string`(소수 2자리와 ` GiB`)
- `formulaLines(need: Need, input: FitInput): string[]`
- `servableTypes(catalog: InstanceCatalog, models: ModelCatalog): Set<string>` (기본 컨텍스트와 동시 요청 1에서 버전 하나라도 `ok`인 GPU 타입)

- [ ] 테스트(`GiB = 2 ** 30`): `memoryNeed({ bytes: 10 * GiB, arch: { layers: 32, kvHeads: 8, headDim: 128 }, context: 8192, concurrency: 1 })`는 `{ fileBytes: 10737418240, overheadBytes: 1073741824, kvBytes: 1073741824, kvKind: 'arch', totalBytes: 12884901888 }`. 동시 요청 4이면 `kvBytes`가 4 GiB, 합계 15 GiB. `arch: null`이면 `kvKind: 'share'`, `kvBytes` 2 GiB, 합계 13 GiB.
- [ ] 테스트(필요 12 GiB): GPU `{ count: 1, memMiBEach: 15360, memMiBTotal: 15360 }`은 `ok`, 여유 0.2, `gpus` 1. `12288` 1개는 `tight`, 여유 0, `gpus` 1. `8192` 1개는 `no`, 여유 -0.5, `gpus` null. `8192` 4개(합계 32768)는 `ok`, `gpus` 2. `24576` 8개는 `ok`, `gpus` 1. 합계가 정확히 `필요 ÷ 0.9`인 경우(필요 9 GiB, 합계 10240 MiB)는 `ok`. `memMiBTotal: 0`과 `count: 0`은 null. `{ count: 4, memMiBEach: 8192, memMiBTotal: 24576 }`처럼 개수 x 개당 메모리가 합계와 다르면 합계로 판정하고 `gpus`는 null.
- [ ] 테스트: `fitsCpu`는 12288에서 true, 12287에서 false. `customBytes(7.6, 4)`는 3800000000. `formulaLines`는 구조 값이 있을 때 아래 4줄, 없을 때 셋째 줄이 `kv_cache  = file x 0.2 (model structure not read) = 2.00 GiB`.

```
file      = 10.00 GiB
overhead  = file x 0.1 = 1.00 GiB
kv_cache  = 2 x 32 layers x 8 kv_heads x 128 head_dim x 8192 tokens x 2 bytes x 1 requests = 1.00 GiB
required  = file + overhead + kv_cache = 12.00 GiB
```

- [ ] 테스트: `servableTypes`는 모델이 없으면 빈 집합, GPU 메모리 값이 없는 타입과 일반 타입은 넣지 않는다.
- [ ] RED 확인 후 구현, `npx vitest run packages/shared` 통과.
- [ ] 문구 키 추가(`nav.gpu`, `gpu.*`, `collect.job.models`). 기존 i18n 키 일치 테스트와 영어 출력에 한글이 없는 테스트가 통과해야 한다.

### Task 3: `models` 수집 작업

**Files:** Create `packages/collector/src/hf.ts`, `hf.test.ts`, `packages/collector/src/jobs/models.ts`, `models.test.ts`. Modify `packages/collector/src/deps.ts`, `cli.ts`, `runJob.ts`, `testing/fakes.ts`, `packages/store/src/keys.ts`, `keys.test.ts`, 관련 테스트.

**Interfaces (Produces):**
- `MODEL_CATALOG_KEY = 'catalog/models.json.gz'` (`store/keys.ts`)
- `HfModelInfo { id: string; gated: boolean; params: number | null; dtypes: Record<string, number>; files: Array<{ name: string; size: number }> }`
- `HfError extends Error { status: number }`, `HfApi { model(repo: string): Promise<HfModelInfo>; config(repo: string): Promise<unknown | null> }` (`config`는 401, 403, 404에서 null), `makeHfApi(fetchFn?: typeof fetch): HfApi` (헤더 `user-agent: spot-monitor-collector`, 토큰 없음, 30초 제한)
- `parseHfModel(raw: unknown): HfModelInfo`, `parseArch(config: unknown): ModelArch | null`, `safetensorsBytes(files): number`, `ggufBytes(files, quant: string): number | null`, `dtypeLabel(dtypes): string`
- `Deps.hf: HfApi`, `JobName`에 `'models'`, CLI의 `models` 작업과 사용법 문구
- `runModels(deps: Deps, o?: { config?: ModelConfig; spacingMs?: number }): Promise<JobResult>` (`count`는 카탈로그의 모델 수)

- [ ] 테스트(fixture): `parseHfModel`은 Qwen에서 `params` 7615616512, `dtypes` `{ BF16: 7615616512 }`, `gated` false. gemma에서 `gated` true. `safetensorsBytes`는 Qwen 15231271888, gemma 18483466448. `ggufBytes`는 `Q4_K_M` 4683074240, `Q6_K` 6254199488(`Q6_K_L` 파일은 세지 않는다), `Q8_0` 8098525888, 없는 이름은 null, 나뉜 파일 `x-Q8_0-00001-of-00002.gguf`(5)와 `x-Q8_0-00002-of-00002.gguf`(7)은 12. `size`가 없는 파일이 하나라도 있으면 그 버전은 null이다.
- [ ] 테스트: `parseArch`는 Qwen `config.json`에서 `{ layers: 28, kvHeads: 4, headDim: 128, maxContext: 32768 }`. `num_key_value_heads`가 없으면 `num_attention_heads`를 쓴다. 값이 `text_config` 안에 있으면 거기서 읽는다. 0, 음수, 소수, 문자열, 빠진 값은 null.
- [ ] 테스트(`runModels`, 가짜 `HfApi`): 기본 저장소와 양자화 저장소와 GGUF 저장소가 있으면 버전은 `orig`(레이블 `BF16`, `bitsPerParam` 16), 설정의 `id`, `gguf-q4_k_m` 순서다. 접근 제한 저장소는 `arch` null, `gated` true. 기본 저장소가 401이고 이전 값이 없으면 `skipped`에 `not-found`. `.safetensors`도 `.gguf`도 없으면 `no-weights`. 이전 값이 6일 전이면 유지하고 `fetchedAt`이 그대로다. 8일 전이면 제외한다. 양자화 저장소 하나가 실패하면 그 버전만 빠지고 모델은 남는다. 429와 시간 초과는 `error`이고 다음 모델의 수집은 계속한다. 모든 모델이 실패하고 이전 카탈로그가 없으면 `models: no model could be read`를 던진다. 객체 메타데이터에 `built-at`이 있다. 파일 이름이 `<img src=x>-Q4_K_M.gguf`여도 카탈로그에는 설정의 레이블만 있다.
- [ ] RED 확인 후 구현, `npx vitest run packages/collector packages/store` 통과.

### Task 4: scores 우선순위의 `servable` 집합

**Files:** Modify `packages/collector/src/jobs/scores.ts`, `scores.test.ts`.

**Interfaces (Consumes):** `servableTypes`(Task 2), `MODEL_CATALOG_KEY`(Task 3), `buildScoreConfigs(catalog, servable)`(기존).

- [ ] 테스트: 모델 카탈로그 객체가 있고 GPU 메모리가 큰 타입 A만 모델을 서빙할 수 있으면 새로 요청하는 첫 구성이 A다(메모리가 작은 타입 B보다 먼저). 객체가 없으면 순서가 기존 테스트와 같다. 이미 `active`인 구성은 두 경우 모두 요청 목록에 있다. 객체가 깨진 JSON이면 빈 집합으로 읽고 실행은 성공한다.
- [ ] RED 확인 후 구현, `npx vitest run packages/collector` 통과.

### Task 5: API와 서비스 워커

**Files:** Modify `packages/api/src/data/objectCache.ts`, `routes/catalog.ts`, `data/status.ts`, `routes/data.test.ts`, `packages/web/src/pwa/swConfig.ts`, `swConfig.test.ts`.

**Interfaces (Produces):** `GET /api/catalog/models`(객체가 없으면 503 `{ error: 'models-not-ready' }`, 있으면 `sendCached`), `cacheKeys()`에 `MODEL_CATALOG_KEY`, `EXPECTED_INTERVAL_SEC.models = 86400`, 서비스 워커 규칙 `catalog\/(?:instances|models)$`.

- [ ] 테스트: 객체가 없으면 503과 `models-not-ready`. 있으면 200, `etag`, `x-data-age`. `If-None-Match`가 같으면 304. 공개 방식에서 쿠키 없이 200. `/api/status`의 `models` 작업은 `expectedIntervalSec` 86400. 서비스 워커 규칙은 `/api/catalog/models`에 맞고 `/api/catalog/modelsx`에는 맞지 않는다.
- [ ] RED 확인 후 구현, `npx vitest run packages/api packages/web/src/pwa` 통과.

### Task 6: 화면 로직

**Files:** Create `packages/web/src/views/gpu/gpuState.ts`, `gpuState.test.ts`, `fitRows.ts`, `fitRows.test.ts`.

**Interfaces (Produces):**
- `GpuState { model: string | null; variant: string | null; context: number; concurrency: number; view: 'table' | 'matrix'; sort: GpuSort; region: string; paramsB: number | null; bits: number | null }`, `GpuSort = 'fit' | 'price' | 'headroom' | 'gpuMem' | 'type'`, `CUSTOM_MODEL = 'custom'`, `MODELS_PATH = '/api/catalog/models'`
- `parseGpu(query: URLSearchParams): GpuState`, `gpuToQuery(s: GpuState): Record<string, string | null>`, `DEFAULT_GPU`. 주소 이름은 `model`, `q`, `ctx`, `conc`, `view`, `sort`, `region`, `params`, `bits`이고 기본값은 주소에 쓰지 않는다. `region`은 현황 화면과 같은 값(리전 short 또는 `all`)이다.
- `resolveModel(s: GpuState, models: ModelCatalog | null): { entry: ModelEntry | null; variant: ModelVariant | null; custom: boolean; input: FitInput | null }` (없는 모델은 첫 모델, 없는 양자화는 첫 버전, `custom`은 `params`와 `bits`가 모두 있을 때만 `input`이 있다)
- `FitRow { spec: InstanceSpec; fit: Fit | null; regions: Record<string, RegionSummary | null>; minPrice: number | null; minRegion: string | null }`
- `buildFitRows(catalog: InstanceCatalog, snapshots: Record<string, RegionSnapshot | undefined>, need: Need, codes: string[]): FitRow[]` (`isGpuType`인 타입 가운데 `codes`의 리전이 하나라도 제공하는 타입)
- `sortFitRows(rows: FitRow[], sort: GpuSort): FitRow[]` (`fit`은 `ok`, `tight`, `no`, 판정 없음 순서이고 같은 판정 안에서는 최저가순. 값이 없는 행은 뒤)
- `matrixRows(catalog: InstanceCatalog, needs: Need[], codes: string[]): Array<{ spec: InstanceSpec; cells: Array<Fit | null> }>`
- `cpuCandidateCount(catalog, snapshots, need: Need, codes: string[]): number` (일반 타입 가운데 메모리가 충분하고 `codes`의 리전에 가격이 있는 타입 수)

- [ ] 테스트: 주소 왕복(기본값은 빈 주소), Review Focus 3의 잘못된 값이 기본값이 된다. `resolveModel`의 네 경우. `buildFitRows`는 스냅샷이 없는 리전의 칸이 null이고 판정은 있다. 정렬 5가지. `matrixRows`의 칸 수는 버전 수와 같다. `cpuCandidateCount`는 가격이 없는 타입을 세지 않는다.
- [ ] RED 확인 후 구현, `npx vitest run packages/web/src/views/gpu` 통과.

### Task 7: GPU와 모델 화면

**Files:** Create `packages/web/src/views/gpu/GpuView.tsx`, `GpuView.module.css`, `GpuView.test.tsx`, `ModelForm.tsx`, `NeedLine.tsx`, `FitTable.tsx`, `FitMatrix.tsx`, `FitChart.tsx`. Modify `packages/web/src/App.tsx`, `components/TopBar.tsx`, `views/collect/CollectView.tsx`, 관련 테스트.

**Interfaces (Consumes):** Task 2, 6의 함수, `useSnapshots`, `useResource`, `CATALOG_PATH`, `summariesOf`, `scoreGap`, `formatUsd`, `formatGpu`, `Segmented`, `CodeWindow`, `FilterBar`의 `useTyped`와 `TEXT`, `regionCodes`, `shownRegion`.

- `SCREENS`에 `{ path: '/gpu', label: 'nav.gpu' }`를 셋째로 추가한다.
- `ModelForm`: 모델 `select`(카탈로그의 이름순, 마지막에 "직접 입력"), 양자화 `Segmented`(선택한 모델의 버전만), 컨텍스트와 동시 요청 입력, 직접 입력일 때 파라미터 수(십억)와 파라미터당 비트 수 입력. 접근 제한 모델과 구조 값이 없는 모델은 한 줄로 그 사실을 표시한다. 컨텍스트가 모델의 `maxContext`보다 크면 한 줄로 알린다.
- `NeedLine`: "필요 메모리 N GiB (추정)", 모델 수집 시각, `details` "계산식 보기" 안에 `CodeWindow`(`name="formula"`, 내용은 `formulaLines`).
- `FitTable`: 컬럼은 타입(타입 화면 링크), GPU, 판정(추정), 여유, GPU 수, 리전마다 최저가와 점수. 전체 리전이 아니면 할인율과 중단 빈도도 보인다. 판정은 글자와 색(`--ok`, `--warn`, `--danger`)으로 표시한다. `불가`와 판정 없음 행은 흐린 글자다.
- `FitMatrix`: 행은 GPU 타입, 컬럼은 선택한 모델의 버전, 칸은 판정과 여유.
- `FitChart`: `ScatterChart`(`x` 표시 리전의 최저가, `y` GPU 메모리 합계 GiB, `series` 판정, `refLines={{ y: 필요 GiB }}`, `highlight`는 `ok`). 가격이 없는 타입은 그리지 않고 그 수를 차트 아래에 적는다.
- GGUF 버전이면 "CPU 추론: 메모리 N GiB 이상인 일반 타입 M개(추정)"와 `/find?mem=<올림한 GiB>-` 링크를 보인다.
- 표 아래 안내: 판정은 추정이라는 것, 양자화 형식과 GPU 세대의 호환 여부는 확인하지 않았다는 것, 제외한 저장소 수.
- `CollectView`: 모델 카탈로그의 수집 시각, 모델 수, 제외한 저장소 ID 목록 한 줄.
- 선택자: `[data-view="gpu"]`, `select[name="model"]`, `[data-need]`, `tr[data-fit="ok|tight|no|unknown"]`, `[data-chart="fit"]`, `[data-copy="formula"]`, `a[data-to-find]`.

- [ ] 테스트: 모델과 양자화를 바꾸면 주소와 필요 메모리와 행의 판정이 바뀐다. 직접 입력에 값을 넣으면 판정이 나오고 카탈로그가 503이어도 직접 입력은 동작한다. 조합 보기의 컬럼 수는 버전 수다. 계산식 상자의 문자열이 `formulaLines`와 같다. GGUF 버전에서만 CPU 추론 줄이 보인다. 카탈로그가 3일 넘게 오래되면 사유가 보인다. 메뉴에 "GPU와 모델"이 있고 `/gpu`에서 화면이 열린다. 영어 화면에 한글이 없다.
- [ ] RED 확인 후 구현, `npm run check` 통과.

### Task 8: 개발 데이터, e2e, 매니페스트, 배포 후 검증

**Files:** Modify `scripts/make-dev-data.mjs`, `fixtures/dev-data/**`, `packages/web/e2e/a11y.spec.ts`, `infra/k8s/cronjobs.yaml`, `scripts/infra.test.mjs`, `scripts/deploy.test.sh`(CronJob 수를 세는 테스트가 있으면), `scripts/verify-lib.mjs`, `verify-lib.test.mjs`, `verify-live.mjs`. Create `packages/web/e2e/gpu.spec.ts`.

- [ ] `make-dev-data.mjs`가 fixture의 응답으로 `runModels`를 실행해 `catalog/models.json.gz`를 쓴다(모델 3개: 구조 값이 있는 모델, 접근 제한 모델, GGUF 버전이 있는 모델).
- [ ] `cronjobs.yaml`에 CronJob `spot-monitor-models`(`"50 3 * * *"`, `activeDeadlineSeconds: 600`, 인자 `models`, 나머지는 advisor와 같다)를 추가하고 `infra.test.mjs`의 이름 목록, 일정 표, 일시 중지 표를 5개로 고친다.
- [ ] e2e `gpu.spec.ts`: 모델을 바꾸면 행이 바뀐다. 조합 보기 전환. 직접 입력. 계산식 복사. 조건 검색 링크가 메모리 조건을 갖고 열린다. 360x800에서 가로로 넘치지 않는다. `a11y.spec.ts`에 `/gpu`와 `/gpu?view=matrix`를 추가한다.
- [ ] `verify-live`: 모델 카탈로그가 모델 1개 이상을 반환하고 `x-data-age`가 2일 미만이다. 브라우저에서 `/gpu`에 판정이 있는 행이 보인다.
- [ ] `npm run check`, `npm run e2e` 통과.

### Task 9: 리뷰, 수정, 배포, 확인

- [ ] 새 리뷰어 한 명의 전체 리뷰와 수정 한 번.
- [ ] 배포 전 노드 배치 확인, 백필 Job 없음 확인, `scripts/deploy.sh image`, `scripts/deploy.sh manifests --dry-run`, `scripts/deploy.sh manifests`, 배포 후 노드 배치 확인.
- [ ] 첫 실행: `kubectl --context icn-eks-01 -n spot-monitor create job spot-monitor-models-first --from=cronjob/spot-monitor-models`, 완료를 기다려 로그의 모델 수와 제외한 저장소를 ledger에 적고 그 Job을 삭제한다. Pod에서 huggingface.co로 요청이 되지 않으면 여기서 멈추고 보고한다.
- [ ] `node scripts/verify-live.mjs` 통과. 실패하면 이미지 `d1d8943f07be`(계획 1d Task 5가 배포한 이미지. 그보다 오래된 이미지는 scores 작업을 다시 실행하면 안 된다)와 이전 매니페스트로 되돌리고 CronJob `spot-monitor-models`를 삭제한다.
- [ ] 다음 scores 실행의 로그에서 요청한 구성 수가 배포 전보다 줄지 않았는지 확인한다.
