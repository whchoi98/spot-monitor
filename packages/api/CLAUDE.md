# API

## Role
Answers the browser from stored values and serves the built web files. It collects nothing: every value comes from S3 or DynamoDB, and the only outside calls are to Bedrock for the chat and for forecast explanations.

## Invariants and gotchas
- With `ACCESS=public` every `/api` route is open to anyone. A new route must be cheap, or be counted against a limit before it does the expensive part.
- A route never calls the EC2 API or the GPU server. Add the value to a collection job instead.
- A request that changes something or costs a model call goes through the same checks as the existing POST routes, in this order: own origin and the `x-spot-monitor` header, the visitor pass, the body, the limits, the model.
- The visitor cookie travels only with `/api/presence`. Another route that counts by visitor takes the signed pass of `/api/presence/pass`.
- The log holds no question, no answer, no cookie and no pass. An address is logged only when a limit refuses it.
- Snapshots and catalogs are served as the stored gzip bytes. Do not parse and serialize them in a route.
- `DEV_AUTH` and `CHAT_FAKE_MODEL` make the server refuse to start when `NODE_ENV` is `production`. Keep it so for any new switch that is for local runs.

## Entry point
`src/app.ts` puts the plugins and routes together; `src/config.ts` lists every environment variable with its default.
