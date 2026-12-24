# API Reference

The API serves the web app of its own origin. It is not a public data service: the paths and fields can change with any deployment. The types of the answers are in `packages/shared/src/api.ts`, `chat.ts`, `forecast.ts` and `types.ts`.

## Base URL
`/api` on the origin of the site; `http://localhost:8080/api` for a local run. `GET /healthz` and `/auth/*` are outside `/api`.

## Authentication
With `ACCESS=public`, which is how the site runs, no route needs a sign-in. With `ACCESS=login` every route under `/api` needs the session cookie that the hosted sign-in sets, and `GET /api/me` returns the signed-in user.

Requests that change something or cost a model call need more:

| Requirement | Applies to | Failure |
|-------------|------------|---------|
| Header `x-spot-monitor: 1`, and a request from the site's own origin | every `POST` | 403 `cross-site` |
| Visitor cookie `sm_visitor`, set by `GET /api/presence` | `POST /api/presence`, `POST /api/presence/pass` | 400 `no-visitor`, 401 `visitor` |
| Header `x-visitor-pass` with the pass of `POST /api/presence/pass`, valid for 10 minutes | `POST /api/forecast/explain`, `POST /api/chat` | 401 `pass`, 401 `no-visitor` |

## Endpoints

### Snapshots and catalogs

These answers are stored gzip JSON. They carry an `ETag` (send it back as `If-None-Match` for a 304) and `x-data-age`, the seconds since the data was built.

#### Get the snapshot of a Region
```http
GET /api/snapshot/:region
```

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `region` | string | Yes | A Region code of `packages/shared/src/config/regions.json` |

**Response** `200 OK`: every type of the Region with its prices by AZ, On-Demand price, placement score and interruption band. `304` when unchanged, `404` `unknown-region`, `503` `snapshot-not-ready`.

#### Get the instance catalog
```http
GET /api/catalog/instances
```

**Response** `200 OK`: specifications of the instance types and the AZs of each Region. `503` `catalog-not-ready`.

#### Get the model catalog
```http
GET /api/catalog/models
```

**Response** `200 OK`: open-weight models with their versions and file sizes. `503` `models-not-ready`.

### History

#### Get a series
```http
GET /api/series?kind=price&region=ap-northeast-2&type=g6.xlarge&days=14
GET /api/series?kind=score&region=ap-northeast-2&config=f:m7g&days=14
```

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `kind` | string | Yes | `price` or `score` |
| `region` | string | Yes | Region code |
| `type` | string | For `price` | Instance type |
| `config` | string | For `score` | `t:<type>` for a GPU type, `f:<family>` for a family |
| `days` | integer | No | 1 to 90 (default: 14) |

**Response** `200 OK`: one entry per AZ (or one for the Region with `score`) with `[time, value]` points. The first point can lie before the window, because it is the value in effect at its start. A name the catalog does not have gives an empty list. `400` `bad-request`, `429` `rate-limited` with `retry-after`, `503` `catalog-not-ready`.

### Status

#### Get the status of the jobs
```http
GET /api/status
```

**Response** `200 OK`: last success and last error of each job and Region, the progress of the score collection, and today's use of the explanations and the chat. On the public site an error is shown by its name only.

### Forecasts

#### Get a forecast
```http
GET /api/forecast?type=g6.xlarge&region=ap-northeast-2
```

**Response** `200 OK`: the stored forecast of price and score with its explanation, `null` for a pair without one, and the average score by weekday and hour. `400` `bad-request`.

#### Ask for an explanation
```http
POST /api/forecast/explain
```

**Request Body**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `type` | string | Yes | Instance type |
| `region` | string | Yes | Region code |

**Response** `200 OK`: the forecast with its explanation. `made` says whether this request made a new one, and `refused` why not: `limit-day`, `limit-visitor`, `failed` or `no-forecast`. A recent explanation is returned as it is. `400` `bad-request`, `401` `pass`, `403` `cross-site`.

### Chat

#### Ask a question
```http
POST /api/chat
```

**Request Body**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `lang` | string | Yes | `ko` or `en` |
| `turns` | array | Yes | Earlier turns and, last, the new question, each `{ "role": "user" \| "assistant", "text": string }`. At most 6 earlier turns with 4,000 characters together, and 500 characters for the question |

**Response** `200 OK` as `text/event-stream`. The stream ends with one `done` or `error` event.

| Event | Fields | Meaning |
|-------|--------|---------|
| `status` | `phase`, `tool` | The answer starts, waits for a tool, or is being written |
| `delta` | `text` | The next part of the answer |
| `ref` | `ref` | A screen that shows the same data |
| `done` | `stop`, `dataAt`, `calls` | The end; `dataAt` is the oldest collection time that was read |
| `error` | `reason` | The answer failed, for example `model`, `timeout` or `restarting` |

Before the stream starts: `400` `bad-request`, `401` `no-visitor`, `403` `cross-site`, `413` for a body that is too large, `429` `busy`, `rate-limited` or `daily-limit` with `retry-after`, `503` `chat-off` or `unavailable`.

### Visitors

#### Get the number of visitors
```http
GET /api/presence
```

**Response** `200 OK`: browsers on the site now (`active`) and since the count began (`total`). Sets the visitor cookie when the browser has none. `503` `presence-unavailable`.

#### Signal that a page is open
```http
POST /api/presence
```

**Response** `200 OK` with the same body. `400` `no-visitor`, `403` `cross-site`.

#### Get a visitor pass
```http
POST /api/presence/pass
```

**Response** `200 OK`: `{ "pass": string, "exp": number }`, with `exp` in epoch seconds. `401` `visitor`, `403` `cross-site`.

### Sign-in and health

| Method and path | Description |
|-----------------|-------------|
| `GET /auth/login`, `GET /auth/callback`, `GET /auth/logout` | The hosted sign-in; with `ACCESS=public` they lead to `/` |
| `GET /api/me` | The signed-in user, only with `ACCESS=login` |
| `GET /healthz` | `{ "ok": true }`, for the probes |

## Error Codes

Errors have the body `{ "error": "<code>" }`.

| Code | Description |
|------|-------------|
| 400 | Bad Request - a parameter or the body is not valid |
| 401 | Unauthorized - no session, visitor cookie or visitor pass |
| 403 | Forbidden - the request does not come from the site's own page |
| 404 | Not Found - unknown path or Region |
| 413 | Content Too Large - the body of a chat request is too large |
| 429 | Too Many Requests - a limit is used up; `retry-after` says for how many seconds |
| 503 | Service Unavailable - the data is not loaded yet, the chat is off, or a counter cannot be read |

## Rate Limits
Requests are limited per address. Reads of the history, explanations and chat questions have limits of their own, by visitor, address and day. The defaults and their variables are in `packages/api/src/config.ts`; a refused request gets 429 with `retry-after`, except an explanation, which answers 200 with `refused`.
