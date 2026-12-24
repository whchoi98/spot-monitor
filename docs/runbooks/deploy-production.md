# Runbook: Deploy to production

<a href="#english"><img src="https://img.shields.io/badge/lang-English-blue.svg" alt="English"></a>
<a href="#korean"><img src="https://img.shields.io/badge/lang-한국어-red.svg" alt="Korean"></a>

---

<a id="english"></a>

# English

## Overview
Deploys Spot Monitor from `main` with `scripts/deploy.sh`: the CloudFormation stacks, the app image, the Kubernetes manifests and the GPU server of the forecasts. Every step has a dry run, and a step with nothing to change changes nothing.

## When to Use
- A merged change has to reach the public site.
- A stack, a schedule or the GPU server has to change.
- A deployment has to be taken back (see [Rollback](#rollback-en)).

Only the owner starts a deployment. This runbook updates a site that exists; a first installation also needs the steps `callback` and `backfill`, which the comment at the top of `scripts/deploy.sh` describes.

## Prerequisites
- Node.js 24, Docker with buildx, AWS CLI, `kubectl`, `jq`, `envsubst` and `zip`. The image is built for arm64, so use an arm64 machine or one that can emulate it.
- AWS credentials that may change the three stacks and push to the image repositories, and a kubectl context for the cluster.
- `infra/env.local.sh`. If it is missing, `scripts/preflight.sh --emit-env` checks the account and writes it.
- Chromium for the check at the end: `npx playwright install chromium`.
- A start time between minute 31 and minute 15 of the hour. The GPU server starts at minute 22 and the forecast job at minute 25, and until minute 30 a changed schedule can start a run that it missed.

## Procedure

Run every command from the root of the repository, in one shell.

### 1. Check the source and record what runs now

```bash
git switch main && git pull --ff-only
git status --short
npm install && npm run check
```

`git status --short` prints nothing, and `npm run check` ends without a failure. Stop here when one of them does not.

```bash
. infra/env.local.sh
scripts/deploy.sh status
kubectl --context "$KUBE_CONTEXT" -n spot-monitor get deployment spot-monitor-api \
  -o jsonpath='{.spec.template.spec.containers[0].image}' | sed 's/.*://'; echo
git log --oneline -20
```

Write down the image tag and the commit of the last deployment: the rollback needs both. `status` prints the address of the site, so do not paste its output in a public place.

### 2. Choose the steps

Replace `<deployed-commit>` with the commit of the last deployment.

```bash
git diff --name-only <deployed-commit> HEAD
```

| Changed path | Steps to run |
|---|---|
| `infra/core.yaml` | 3 |
| `packages/`, `Dockerfile`, `package.json`, `package-lock.json`, `tsconfig*.json` | 4, 5 |
| `infra/k8s/` without the two files of the next row | 5 |
| `serving/chronos/`, `infra/forecast.yaml`, `infra/k8s/chronos.yaml`, `infra/k8s/gpu-nodepool.yaml` | 6 |
| `infra/edge.yaml` | 7 |

Step 5 always needs the image of the checked-out source. When it says that the repository has no such image, run step 4 first.

### 3. Core stack

```bash
scripts/deploy.sh core --dry-run
```

Stop when a line ends in `(replacement)`: a replaced table or bucket loses its data, and no step of this runbook brings it back.

```bash
scripts/deploy.sh core
scripts/deploy.sh status
```

`status` shows `UPDATE_COMPLETE` for `spot-monitor-core`.

### 4. App image

```bash
scripts/deploy.sh image
```

The last line is `pushed`, or the step says that the repository already holds the tag. A pushed tag cannot be overwritten. It has no effect until step 5 uses it.

### 5. API and jobs

```bash
scripts/deploy.sh manifests --dry-run | grep -v unchanged
```

The first line names the image tag of step 4. The API server and the jobs are listed as `configured` when they get a new image.

```bash
scripts/deploy.sh manifests
kubectl --context "$KUBE_CONTEXT" -n spot-monitor get deployment spot-monitor-api \
  -o jsonpath='{.spec.template.spec.containers[0].image}' | sed 's/.*://'; echo
```

The step waits for the new Pods and says `pods running: 2`. The second command prints the new tag. A job that runs now keeps its old image until it ends.

### 6. GPU server of the forecasts

```bash
scripts/deploy.sh forecast --dry-run
kubectl --context "$KUBE_CONTEXT" -n spot-monitor get cronjob spot-monitor-chronos \
  -o jsonpath='{.spec.jobTemplate.spec.template.spec.containers[0].image}' | sed 's/.*://'; echo
```

Compare the serving image tag of the dry run with the tag in the cluster. A different tag starts a build that takes minutes, so it has to come from a change in `serving/chronos/`.

```bash
scripts/deploy.sh forecast
kubectl --context "$KUBE_CONTEXT" -n spot-monitor get cronjob spot-monitor-chronos spot-monitor-forecast
```

Both CronJobs show `SUSPEND` as `False`, and the schedule is the one of `infra/k8s/chronos.yaml`. This step also ends an earlier `scripts/deploy.sh forecast --off`.

### 7. CloudFront

```bash
scripts/deploy.sh edge --dry-run
scripts/deploy.sh edge
scripts/deploy.sh status
```

Stop after the dry run when a line ends in `(replacement)`: a new distribution has a new address. `status` shows `UPDATE_COMPLETE` for `spot-monitor-edge`.

## Verification

```bash
node scripts/verify-live.mjs
scripts/deploy.sh status
aws cloudwatch describe-alarms --region "$AWS_REGION" --alarm-name-prefix spot-monitor \
  --state-value ALARM --query 'MetricAlarms[].AlarmName' --output text
```

- [ ] `verify-live.mjs` ends with exit code 0. It counts as one visit and asks the chat three questions; `--no-chat` leaves the questions out.
- [ ] `status` shows every stack as `CREATE_COMPLETE` or `UPDATE_COMPLETE`, and no job as suspended.
- [ ] The list of alarms is empty.

After the next minute 40, look at the first forecast of the new version:

```bash
kubectl --context "$KUBE_CONTEXT" -n spot-monitor get jobs --sort-by=.metadata.creationTimestamp | tail -6
kubectl --context "$KUBE_CONTEXT" get nodes -l karpenter.sh/nodepool=chronos-gpu
```

- [ ] The newest `spot-monitor-chronos` and `spot-monitor-forecast` jobs are `Complete`.
- [ ] No GPU node is left (`No resources found`).

<a id="rollback-en"></a>

## Rollback

### The API only, at once

Brings back the Pods of the version before. The jobs keep the new image, so follow with the full rollback.

```bash
kubectl --context "$KUBE_CONTEXT" -n spot-monitor rollout undo deployment/spot-monitor-api
kubectl --context "$KUBE_CONTEXT" -n spot-monitor rollout status deployment/spot-monitor-api --timeout=420s
```

### Everything, from the earlier commit

`deploy.sh` takes the tag and the manifests from the files next to it, so an earlier version is deployed from a second checkout. Replace `<deployed-commit>` with the commit written down in step 1.

```bash
ROLLBACK_DIR="$(mktemp -d)/spot-monitor"
git worktree add --detach "$ROLLBACK_DIR" <deployed-commit>
cp infra/env.local.sh "$ROLLBACK_DIR/infra/"
(cd "$ROLLBACK_DIR" && scripts/deploy.sh image --dry-run && scripts/deploy.sh manifests --dry-run | grep -v unchanged)
```

Go on only when the image tag is the one written down in step 1. Then run the steps that were deployed; `forecast` only when step 6 ran.

```bash
(cd "$ROLLBACK_DIR" && scripts/deploy.sh manifests)
(cd "$ROLLBACK_DIR" && scripts/deploy.sh forecast)
```

Check it with the commands of the Verification section, then remove the checkout:

```bash
rm -f "$ROLLBACK_DIR/infra/env.local.sh"
git worktree remove "$ROLLBACK_DIR"
```

### A stack

Run `core --dry-run` or `edge --dry-run` in the same checkout, read the changes, then run the step without `--dry-run`. This brings back settings, not deleted or replaced resources. A failed update keeps what it made: correct the template and run the step again.

### Stop instead of going back

These two commands change no version. The first turns off the forecasts and the GPU server, the second every job; the site keeps showing the last values. `scripts/deploy.sh forecast` and `scripts/pause.sh off` start them again.

```bash
scripts/deploy.sh forecast --off
scripts/pause.sh on
```

### What cannot be undone

- A pushed image stays in the repository. It costs storage and has no other effect.
- Values that the jobs stored stay stored.
- Do not deploy an image older than `d1d8943f07be`: its scores job sends another form of request, and EC2 accepts only a limited number of new forms per day.

## Notes
- Last verified: not yet run (written 2026-12-24)
- Before this runbook was written, the rollback checkout was tried with dry runs only, on 2026-12-24: the checkout of the deployed commit gave the tag of the running image.

---

<a id="korean"></a>

# 한국어

## 개요
`scripts/deploy.sh`로 `main`의 Spot Monitor를 배포합니다. 대상은 CloudFormation 스택, 앱 이미지, Kubernetes 매니페스트, 예측용 GPU 서버입니다. 모든 단계에 dry run이 있고, 바꿀 것이 없는 단계는 아무것도 바꾸지 않습니다.

## 사용 시점
- 병합한 변경을 공개 사이트에 반영해야 할 때
- 스택, 실행 일정, GPU 서버를 바꿔야 할 때
- 배포를 되돌려야 할 때([롤백](#rollback-ko) 참고)

배포는 소유자만 시작합니다. 이 런북은 이미 있는 사이트를 갱신합니다. 처음 설치할 때는 `callback`과 `backfill` 단계도 필요하며, `scripts/deploy.sh` 맨 위의 주석에 설명이 있습니다.

## 사전 요구 사항
- Node.js 24, buildx를 포함한 Docker, AWS CLI, `kubectl`, `jq`, `envsubst`, `zip`. 이미지를 arm64용으로 빌드하므로 arm64 컴퓨터나 arm64를 에뮬레이션하는 컴퓨터를 사용합니다.
- 세 스택을 변경하고 이미지 저장소에 푸시할 수 있는 AWS 자격 증명과 클러스터의 kubectl context
- `infra/env.local.sh`. 없으면 `scripts/preflight.sh --emit-env`가 계정을 점검하고 이 파일을 만듭니다.
- 마지막 확인에 쓰는 Chromium: `npx playwright install chromium`
- 매시 31분부터 다음 시각 15분 사이의 시작 시각. GPU 서버는 22분에, 예측 작업은 25분에 시작하고, 30분까지는 변경한 일정 때문에 놓친 실행이 시작될 수 있습니다.

## 절차

모든 명령은 저장소 루트에서 같은 셸로 실행합니다.

### 1. 소스 확인과 현재 버전 기록

```bash
git switch main && git pull --ff-only
git status --short
npm install && npm run check
```

`git status --short`는 아무것도 출력하지 않고 `npm run check`는 실패 없이 끝나야 합니다. 하나라도 다르면 여기서 멈춥니다.

```bash
. infra/env.local.sh
scripts/deploy.sh status
kubectl --context "$KUBE_CONTEXT" -n spot-monitor get deployment spot-monitor-api \
  -o jsonpath='{.spec.template.spec.containers[0].image}' | sed 's/.*://'; echo
git log --oneline -20
```

이미지 태그와 마지막으로 배포한 커밋을 적어 둡니다. 롤백에 둘 다 필요합니다. `status`는 사이트 주소를 출력하므로 출력을 공개된 곳에 붙여 넣지 않습니다.

### 2. 실행할 단계 선택

`<deployed-commit>`을 마지막으로 배포한 커밋으로 바꿉니다.

```bash
git diff --name-only <deployed-commit> HEAD
```

| 변경된 경로 | 실행할 단계 |
|---|---|
| `infra/core.yaml` | 3 |
| `packages/`, `Dockerfile`, `package.json`, `package-lock.json`, `tsconfig*.json` | 4, 5 |
| 다음 행의 두 파일을 뺀 `infra/k8s/` | 5 |
| `serving/chronos/`, `infra/forecast.yaml`, `infra/k8s/chronos.yaml`, `infra/k8s/gpu-nodepool.yaml` | 6 |
| `infra/edge.yaml` | 7 |

5단계에는 항상 현재 소스의 이미지가 필요합니다. 저장소에 그 이미지가 없다고 나오면 4단계를 먼저 실행합니다.

### 3. core 스택

```bash
scripts/deploy.sh core --dry-run
```

`(replacement)`로 끝나는 줄이 있으면 멈춥니다. 교체된 테이블이나 버킷의 데이터는 사라지고, 이 런북의 어떤 단계로도 되살릴 수 없습니다.

```bash
scripts/deploy.sh core
scripts/deploy.sh status
```

`status`에서 `spot-monitor-core`가 `UPDATE_COMPLETE`로 표시됩니다.

### 4. 앱 이미지

```bash
scripts/deploy.sh image
```

마지막 줄이 `pushed`이거나, 저장소에 같은 태그가 이미 있다고 나옵니다. 푸시한 태그는 덮어쓸 수 없습니다. 5단계에서 사용하기 전까지는 아무 영향이 없습니다.

### 5. API와 작업

```bash
scripts/deploy.sh manifests --dry-run | grep -v unchanged
```

첫 줄에 4단계의 이미지 태그가 나옵니다. 새 이미지를 받는 API 서버와 작업은 `configured`로 표시됩니다.

```bash
scripts/deploy.sh manifests
kubectl --context "$KUBE_CONTEXT" -n spot-monitor get deployment spot-monitor-api \
  -o jsonpath='{.spec.template.spec.containers[0].image}' | sed 's/.*://'; echo
```

이 단계는 새 Pod가 준비될 때까지 기다린 뒤 `pods running: 2`를 출력합니다. 두 번째 명령은 새 태그를 출력합니다. 지금 실행 중인 작업은 끝날 때까지 이전 이미지를 사용합니다.

### 6. 예측용 GPU 서버

```bash
scripts/deploy.sh forecast --dry-run
kubectl --context "$KUBE_CONTEXT" -n spot-monitor get cronjob spot-monitor-chronos \
  -o jsonpath='{.spec.jobTemplate.spec.template.spec.containers[0].image}' | sed 's/.*://'; echo
```

dry run에 나온 서버 이미지 태그와 클러스터의 태그를 비교합니다. 태그가 다르면 몇 분이 걸리는 빌드가 시작되므로, `serving/chronos/`를 변경했을 때만 달라야 합니다.

```bash
scripts/deploy.sh forecast
kubectl --context "$KUBE_CONTEXT" -n spot-monitor get cronjob spot-monitor-chronos spot-monitor-forecast
```

두 CronJob의 `SUSPEND`가 `False`이고 일정은 `infra/k8s/chronos.yaml`과 같아야 합니다. 이 단계는 앞서 실행한 `scripts/deploy.sh forecast --off`도 해제합니다.

### 7. CloudFront

```bash
scripts/deploy.sh edge --dry-run
scripts/deploy.sh edge
scripts/deploy.sh status
```

dry run에 `(replacement)`로 끝나는 줄이 있으면 그 뒤를 실행하지 않습니다. 배포(distribution)가 새로 만들어지면 주소가 바뀝니다. `status`에서 `spot-monitor-edge`가 `UPDATE_COMPLETE`로 표시됩니다.

## 검증

```bash
node scripts/verify-live.mjs
scripts/deploy.sh status
aws cloudwatch describe-alarms --region "$AWS_REGION" --alarm-name-prefix spot-monitor \
  --state-value ALARM --query 'MetricAlarms[].AlarmName' --output text
```

- [ ] `verify-live.mjs`가 종료 코드 0으로 끝납니다. 방문 한 번으로 집계되고 챗봇에 질문 세 개를 보냅니다. `--no-chat`을 붙이면 질문을 보내지 않습니다.
- [ ] `status`에서 모든 스택이 `CREATE_COMPLETE` 또는 `UPDATE_COMPLETE`이고 중지된 작업이 없습니다.
- [ ] 알람 목록이 비어 있습니다.

다음 40분이 지나면 새 버전의 첫 예측을 확인합니다.

```bash
kubectl --context "$KUBE_CONTEXT" -n spot-monitor get jobs --sort-by=.metadata.creationTimestamp | tail -6
kubectl --context "$KUBE_CONTEXT" get nodes -l karpenter.sh/nodepool=chronos-gpu
```

- [ ] 가장 최근의 `spot-monitor-chronos`와 `spot-monitor-forecast` 작업이 `Complete`입니다.
- [ ] 남아 있는 GPU 노드가 없습니다(`No resources found`).

<a id="rollback-ko"></a>

## 롤백

### API만 즉시 되돌리기

바로 앞 버전의 Pod로 되돌립니다. 작업은 새 이미지를 계속 사용하므로 이어서 전체 롤백을 실행합니다.

```bash
kubectl --context "$KUBE_CONTEXT" -n spot-monitor rollout undo deployment/spot-monitor-api
kubectl --context "$KUBE_CONTEXT" -n spot-monitor rollout status deployment/spot-monitor-api --timeout=420s
```

### 이전 커밋으로 전체 되돌리기

`deploy.sh`는 같은 폴더의 파일에서 태그와 매니페스트를 읽으므로, 이전 버전은 별도로 꺼낸 작업 폴더에서 배포합니다. `<deployed-commit>`을 1단계에서 적어 둔 커밋으로 바꿉니다.

```bash
ROLLBACK_DIR="$(mktemp -d)/spot-monitor"
git worktree add --detach "$ROLLBACK_DIR" <deployed-commit>
cp infra/env.local.sh "$ROLLBACK_DIR/infra/"
(cd "$ROLLBACK_DIR" && scripts/deploy.sh image --dry-run && scripts/deploy.sh manifests --dry-run | grep -v unchanged)
```

이미지 태그가 1단계에서 적어 둔 것과 같을 때만 계속합니다. 그다음 배포했던 단계를 실행합니다. `forecast`는 6단계를 실행했을 때만 필요합니다.

```bash
(cd "$ROLLBACK_DIR" && scripts/deploy.sh manifests)
(cd "$ROLLBACK_DIR" && scripts/deploy.sh forecast)
```

검증 섹션의 명령으로 확인한 뒤 작업 폴더를 지웁니다.

```bash
rm -f "$ROLLBACK_DIR/infra/env.local.sh"
git worktree remove "$ROLLBACK_DIR"
```

### 스택 되돌리기

같은 작업 폴더에서 `core --dry-run`이나 `edge --dry-run`을 실행해 변경 내용을 읽은 뒤 `--dry-run` 없이 실행합니다. 설정은 되돌아가지만 삭제되거나 교체된 리소스는 돌아오지 않습니다. 실패한 업데이트는 만든 것을 그대로 두므로, 템플릿을 고치고 같은 단계를 다시 실행합니다.

### 되돌리지 않고 중지하기

아래 두 명령은 버전을 바꾸지 않습니다. 첫 번째는 예측과 GPU 서버를, 두 번째는 모든 작업을 중지합니다. 사이트는 마지막 값을 계속 보여 줍니다. `scripts/deploy.sh forecast`와 `scripts/pause.sh off`로 다시 시작합니다.

```bash
scripts/deploy.sh forecast --off
scripts/pause.sh on
```

### 되돌릴 수 없는 것

- 푸시한 이미지는 저장소에 남습니다. 저장 비용 외에 다른 영향은 없습니다.
- 작업이 저장한 값은 그대로 남습니다.
- `d1d8943f07be`보다 오래된 이미지는 배포하지 않습니다. 그 이미지의 scores 작업은 다른 형식으로 요청하는데, EC2가 하루에 받아들이는 새 요청 형식의 수가 제한되어 있습니다.

## 참고
- 최종 검증일: 아직 실행 안 함 (2026-12-24 작성)
- 이 런북을 쓰기 전인 2026-12-24에 롤백용 작업 폴더를 dry run으로만 시험했습니다. 배포한 커밋을 꺼낸 폴더에서 운영 중인 이미지와 같은 태그가 나왔습니다.
