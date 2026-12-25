<!-- Prune test: keep a line only if removing it would cause Claude to make a mistake. Leave out what Claude can read from the code or config. -->

# Project Context

## Overview
Spot Monitor is a public web app that compares EC2 Spot prices, savings, placement scores and interruption bands in four Regions. It also estimates which GPU types fit an open-weight model, forecasts the next 7 days, and answers questions in a chat.

## Tech Stack
- TypeScript on Node.js 24, npm workspaces, ES modules. API: Fastify. Web: React 19, Vite, CSS Modules, PWA.
- Python for `serving/chronos` only. Its tests run on any Python 3.9 or newer with the standard library alone; torch and the model code exist only in the image.
- CloudFormation, plain Kubernetes manifests with `${VAR}` placeholders, and bash scripts. No CDK, Terraform or Helm.

## Project Structure
```text
packages/shared      types, calculations and i18n texts, used by the server and bundled into the browser
packages/store       S3 and DynamoDB behind two interfaces, with a local folder and an in-memory version
packages/collector   the CLI the CronJobs run: prices, scores, advisor, catalog, models, forecast
packages/forecast    explanations of forecasts, used by the collector and by the API
packages/api         the API server, which also serves the built web files
packages/web         the browser app; e2e/ holds the Playwright tests
serving/chronos      the GPU server of the forecast model
infra/               CloudFormation stacks (core, edge, forecast) and k8s/ manifests
scripts/             deployment, checks and local data; *.test.sh are their tests
fixtures/            recorded AWS and Hugging Face answers; dev-data/ is generated and ignored by git
docs/superpowers/    design specs and plans, in Korean
tests/               tests of the Claude Code harness only, not of the app
```

## Conventions
- The repository is public. Never write an account ID, an ARN, a CloudFront address, a VPC or subnet ID, or an email address into a tracked file. Real values belong in `infra/env.local.sh`, which git ignores. Run `bash scripts/check-identifiers.sh` before a push and push only when it exits 0; it finds account, VPC, CloudFront and Cognito identifiers, but no email address or resource name.
- A visitor's request never calls the EC2 API or the GPU server. Jobs store values ahead of time and the API reads what is stored, so visitors cannot use up an AWS quota.
- Region codes are written in `packages/shared/src/config/regions.json` and nowhere else.
- Every text on a screen goes through `packages/shared/src/i18n`, with the same keys in `ko.ts` and `en.ts`.
- The cluster is shared with other projects. Load `infra/env.local.sh` and name the context on every call (`kubectl --context "$KUBE_CONTEXT"`), and change only the namespace `spot-monitor` and the node pool `chronos-gpu`.
- Deploy, change a stack or delete a resource only when the owner has approved that action. `scripts/cleanup.sh` runs only on the owner's word.
- Code comments and commit messages are in English. A commit subject is a plain sentence in the imperative, without a type prefix.
- Tests stand next to the code as `*.test.ts` and import the other packages from source (aliases in `vitest.config.ts`), so they need no build. `npm run e2e` and a local API server do need one.

## Key Commands
```bash
npm install
npm run typecheck                              # fast check
npm test                                       # vitest, two script tests, Python tests
npx vitest run packages/api/src/app.test.ts    # one test file
npm run check                                  # typecheck, npm test, identifier check
npm run e2e                                    # build, then Playwright

# The API with the web app on local data, at http://localhost:8080
npm run build && npm run dev-data
DATA_DIR=fixtures/dev-data DEV_AUTH=1 CHAT_FAKE_MODEL=1 node packages/api/dist/server.js
npm run dev -w @spot-monitor/web               # web with hot reload, next to that server

scripts/deploy.sh status                       # what is deployed; other steps need approval
node scripts/release.mjs version X.Y.Z         # sets the version everywhere; the whole procedure is under Releases in README.md
```

Verify a change: `npm run typecheck`, then `npx vitest run <the test files of the change>`
Run it before reporting a change done. A syntax-only check, or a command that failed to start, does not count; if it cannot run here, say which check you skipped and why.

---

## Auto-Sync Rules

Claude applies these while working; nothing runs automatically. Docs change in the same commit as the code they describe, so a reviewer sees both.

- Update `docs/architecture.md` when components or data flows change.
- Add an ADR (`/add-adr`) when a choice would be expensive to reverse or a future reader would ask why it was made.
- Add a module `CLAUDE.md` (`/add-module`) only for a module with rules or gotchas the code does not show.
- Write a runbook (`/add-runbook`) for a procedure someone will repeat under pressure: a deploy, a rollback, a migration.
- Update this file when a command, convention, or structure it describes changes.

### ADR Numbering
Find the highest number in `docs/decisions/ADR-*.md` and increment by 1.
Format: `ADR-NNN-concise-title.md`

## Implementation References
<!-- AUTO-MANAGED:references -->
Layer-by-layer implementation guides in `docs/reference/`. See [INDEX](docs/reference/INDEX.md).
- [Infrastructure](docs/reference/infrastructure.md)
- [Data](docs/reference/data.md)
- [API](docs/reference/api.md)
- [IaC](docs/reference/iac.md)
- [Frontend](docs/reference/frontend.md)
- [UI](docs/reference/ui.md)
- [Security](docs/reference/security.md)
- [Agent · LLM](docs/reference/agent-llm.md)
<!-- /AUTO-MANAGED -->
