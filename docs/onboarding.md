# Developer Onboarding

## Quick Start

### 1. Prerequisites
- [ ] Node.js installed (version 24+, see `.nvmrc`)
- [ ] Python 3 installed (for the tests of `serving/chronos` and of the scripts)
- [ ] Repository cloned from `https://github.com/whchoi98/spot-monitor.git`

A local run needs no AWS account and no environment file. For a deployment you also need Docker, the AWS CLI, `kubectl`, `jq` and access to the account and the cluster.

### 2. Setup
```bash
bash scripts/setup.sh     # checks the versions, runs npm install, installs the commit-msg hook
```

### 3. Verify
```bash
npm run typecheck
npm test
```

Then start the site on local data and open `http://localhost:8080`:

```bash
npm run build
npm run dev-data          # fills fixtures/dev-data from recorded answers, without a call to AWS
DATA_DIR=fixtures/dev-data DEV_AUTH=1 CHAT_FAKE_MODEL=1 node packages/api/dist/server.js
```

## Project Overview
- Read `CLAUDE.md` for project context and conventions
- Read `docs/architecture.md` for system design
- Read `docs/superpowers/specs/` for the approved designs and `docs/superpowers/plans/` for how they were built (in Korean)
- Review `docs/decisions/` for architectural decisions; it holds only the template so far

## Development Workflow
- Work on a branch named `feat/<topic>` and merge it into `main`.
- Write the subject of a commit as a plain sentence in the imperative ("Add the forecast job"), without a type prefix. The commit-msg hook removes `Co-Authored-By` lines.
- For work on the screens, keep the API of the Verify step running and start `npm run dev -w @spot-monitor/web` next to it.
- Before a push, run `npm run check`. Its last part looks for account IDs, VPC resource IDs, CloudFront addresses and Cognito IDs, because the repository is public.
- After a change to a screen, also run `npm run e2e`.

## Key Concepts
- **Spot price change**: AWS reports when a price took effect. Only these times are stored; a value holds until the next one.
- **Placement score**: a value from 1 to 10 for how likely a Spot request is to succeed in a Region. AWS limits how many different requests an account may make in a day, so types are grouped and asked for in turns.
- **Interruption band**: the share of instances of a type that were interrupted in the last month, from the Spot Advisor. The survival estimate on the search screen is computed from it and is not an AWS figure.
- **Layer and snapshot**: each job writes its own file (layer), and the snapshot of a Region joins them. The API serves snapshots.
- **P10, P50, P90**: the forecast gives a range. The actual value is expected below P10 in 10 percent of cases and below P90 in 90 percent.

## Troubleshooting
- **`TABLE_NAME must be set (or set DATA_DIR for a local run)`**: the API was started without `DATA_DIR`. Use the command of the Verify step.
- **The API answers 503 `snapshot-not-ready`**: the data folder is empty. Run `npm run dev-data`.
- **`node packages/api/dist/server.js` is not found or runs old code**: run `npm run build`. The tests read the sources, a local server reads `dist/`.
- **`npm run e2e` cannot start a browser**: run `npx playwright install chromium`.

## Resources
- [API reference](api-reference.md)
- [Implementation references by layer](reference/INDEX.md)
- [Design of the whole system](superpowers/specs/2026-12-19-spot-monitor-design.md) (in Korean)
