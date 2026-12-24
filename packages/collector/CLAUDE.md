# Collector

## Role
The CLI the CronJobs run. Each job reads outside data and stores it; nothing here answers a visitor.

## Invariants and gotchas
- The line `{"job", "region", "ok": true}` is what the alarms count (`JobSuccessFilter` in `infra/core.yaml`). A change to its fields, or a job that stops writing it, sets off the alarms.
- Each job writes only its own layer under `state/`, and the snapshot is rebuilt from the layers. Two jobs that wrote the same object would overwrite each other's values.
- The series hold only the times at which a value changed. Whoever needs an even grid (charts, the forecast) fills the hours between them.
- `backfill` runs only while the prices CronJob is suspended; `scripts/deploy.sh backfill` takes care of that.
- The placement score API limits how many different configurations an account may ask for in a day. A new configuration spends that quota and cannot be taken back, so change the grouping in `src/scoreConfigs.ts` with care.
- The forecast job sends `/finish` to the GPU server after the last prediction, also when it failed. Without it the GPU node stays until the idle limit.

## Entry point
`src/cli.ts` maps the job names to `src/jobs/`; `src/runJob.ts` keeps the status and writes the log line.
