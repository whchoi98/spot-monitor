# Chronos-3 server

## Role
The HTTP server of the forecast model on a GPU node. A CronJob starts it before each forecast, and it ends when the forecast job says so.

## Invariants and gotchas
- At module level only the standard library is imported; torch and the model code are imported inside functions. The tests run without a GPU and without those packages.
- The exit code decides whether the Kubernetes Job starts another Pod: 0 means done, 1 and 143 (SIGTERM, a reclaimed Spot node) mean try again. A new way to end needs the right code.
- `contract/*.json` is read by the tests here and by the TypeScript client in `packages/collector/src/forecast/http.ts`. Change the request or the answer on both sides in one commit.
- The image is amd64, while the app image is arm64. CodeBuild builds it; a workstation build is not used.
- The model files come from the project's own bucket, never from Hugging Face at start. `_COMPLETE` is written last, and a copy without it is not loaded.

## Entry point
`server.py`; its first comment lists the routes and the exit codes.
