# Spot Monitor 계획 7: 예측할 때만 켜는 Spot GPU 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 예측 서버를 매시간 Spot 노드에서 만들고 계산이 끝나면 종료한다.

**Architecture:** 서버는 CronJob의 Pod이고 예측 작업은 지금처럼 Service로 호출한다. 예측 작업이 `POST /finish`로 종료를 알리고, 전용 Karpenter 노드 풀이 빈 노드를 삭제한다.

**Tech Stack:** 기존과 같다. 새 의존성 없음.

**Spec:** `docs/superpowers/specs/2026-12-24-spot-monitor-gpu-per-run-design.md`

## Global Constraints

- 공용 노드 풀 `gpu`와 다른 네임스페이스는 바꾸지 않는다. 클러스터 범위 객체는 `chronos-gpu` 노드 풀 하나다.
- 저장소에 계정 ID, ARN, 주소를 쓰지 않는다. 커밋에 도구 표기를 넣지 않는다.
- 매 작업은 실패하는 테스트를 먼저 확인한다.

## Review Focus

- 회수된 Pod가 코드 0으로 끝나면 Job이 성공으로 끝나고 새 서버가 생기지 않는다: SIGTERM은 0이 아닌 코드여야 한다.
- 서버가 끝내 오지 않을 때 리전마다 20분씩 기다리면 작업의 시간 제한을 넘는다: 기다리는 시간은 전체에서 한 번만 쓴다.
- `/finish`의 응답이 나가기 전에 프로세스가 끝난다: 응답을 보낸 뒤 끝낸다.
- `--off` 뒤의 `pause on`, `pause off`가 예측을 다시 시작한다: 표시가 남아 있어야 한다.
- `gpu` 노드 풀을 쓰는 다른 Pod가 전용 노드에 들어온다: 공용 노드 풀이 먼저 선택되도록 이름이 `gpu`보다 앞에 와야 한다. 테인트 값으로는 막지 못한다.

## Tasks

- [ ] **1. 서버의 종료** (`serving/chronos/server.py`, `tests/test_server.py`): `App.end(reason, code)`는 첫 번째 이유만 남긴다. `serve(app, server, idle_seconds, tick)`는 끝날 때까지 기다리고 종료 코드를 돌려준다. 테스트: `/finish`는 로딩 중에도 200이고 코드 0, 유휴 시간 초과는 0, SIGTERM은 143, 로딩 실패는 1, 예측 중에는 유휴로 보지 않는다.
- [ ] **2. 예측 작업** (`packages/collector/src/forecast/{engine,http}.ts`, `jobs/forecast.ts`): `ForecastEngine.finish(): Promise<void>`는 던지지 않는다. `readyWaitMs` 기본값 1,200,000은 `start`와 다시 기다리는 시간이 함께 쓴다. 테스트: 연결 실패 뒤 준비를 기다려 같은 요청을 다시 보냄, 예산 소진, 설명 생성 전에 `finish` 호출, 실패해도 호출.
- [ ] **3. 매니페스트** (`infra/k8s/gpu-nodepool.yaml`, `infra/k8s/chronos.yaml`, `scripts/infra.test.mjs`): 설계의 값 그대로. 변수 `CHRONOS_REPLICAS`는 `CHRONOS_SUSPEND`가 된다.
- [ ] **4. 스크립트** (`deploy.sh`, `pause.sh`, `cleanup.sh`, `deploy.test.sh`).
- [ ] **5. 운영 점검** (`verify-lib.mjs`, `verify-live.mjs`와 테스트): `forecastOff(forecast, server)`는 두 CronJob이 모두 멈췄을 때만 참이다.
- [ ] **6. "구조" 화면** (`i18n/{ko,en}.ts`, `views/arch/facts.ts`와 테스트): `gpuMinute` 20.
- [ ] **7. 전체 검사, 검토 한 번, 커밋과 푸시, 전환**: 설계의 "전환" 순서로 한다.
