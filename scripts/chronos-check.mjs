#!/usr/bin/env node
// Measures the forecast serving server (serving/chronos) through a port-forward, and checks its
// answers against the contract files. A measurement script: it is not part of an image and no
// test, dev server or job runs it.
//
//   node scripts/chronos-check.mjs --url http://127.0.0.1:18080 --cases shape,short,flat,size,pass
//        [--sizes 128,256,512,1024] [--batches 256] [--runs 3] [--chunk 256] [--batch 256]
//        [--readers 16] [--timeout 120]                              (pass: after `npm run build`)
//
//   shape   2 series of 2,160 steps: fields, order, lengths and quantile order against the contract
//   short   a series of 4 observations alone, and beside a usable one: both requests must be refused
//   flat    one series of 2,160 identical values: the answer must be finite
//   size    2,160-step series x each of --sizes, --runs times each, with each batch size of
//           --batches: request and response size, delay, GPU memory peak
//   pass    every price series with a Spot price and every score series of the four region
//           snapshots, with its real history from the table (TABLE_NAME, BUCKET_NAME, the AWS
//           credentials of the shell): total time, delays, failures. It only reads.
//
// Every line it prints is JSON. It prints counts, sizes and times: no bucket or table name.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CONTRACT = join(ROOT, 'serving', 'chronos', 'contract');

export const HOUR = 3600;
export const CONTEXT_STEPS = 2160;
export const MIN_STEPS = 5;
export const PREDICTION_STEPS = 168;
export const QUANTILES = [0.1, 0.5, 0.9];
const RETENTION_DAYS = 90;

/**
 * The value in effect at each full hour, from the first hour the series has a value to `asOf`
 * (a full hour), the last 2,160 hours at most. Null under 5 hours. `points` are [epoch seconds,
 * value] in any order.
 */
export function hourlyGrid(points, asOf) {
  const sorted = points.filter((p) => p[0] <= asOf && Number.isFinite(p[1])).sort((a, b) => a[0] - b[0]);
  if (sorted.length === 0) return null;
  const first = Math.ceil(sorted[0][0] / HOUR) * HOUR;
  const start = Math.max(first, asOf - (CONTEXT_STEPS - 1) * HOUR);
  const values = [];
  let i = 0;
  let current = null;
  for (let t = start; t <= asOf; t += HOUR) {
    while (i < sorted.length && sorted[i][0] <= t) current = sorted[i++][1];
    values.push(current);
  }
  if (values.length < MIN_STEPS) return null;
  return { start, values };
}

/** What is wrong with a /predict answer for the series that were sent, as sentences; none when it is as the contract says. */
export function answerProblems(answer, ids, levels = QUANTILES, steps = PREDICTION_STEPS) {
  const problems = [];
  if (typeof answer !== 'object' || answer === null) return ['the answer is not an object'];
  if (typeof answer.model !== 'string' || answer.model === '') problems.push('model is not a string');
  if (!Array.isArray(answer.predictions)) return [...problems, 'predictions is not an array'];
  if (answer.predictions.length !== ids.length) problems.push(`${answer.predictions.length} predictions for ${ids.length} series`);
  const keys = levels.map(String);
  answer.predictions.forEach((p, n) => {
    if (p?.item_id !== ids[n]) problems.push(`prediction ${n} is for ${JSON.stringify(p?.item_id)}, not the series sent at that place`);
    const q = p?.quantiles;
    if (typeof q !== 'object' || q === null) { problems.push(`prediction ${n} has no quantiles`); return; }
    if (Object.keys(q).join() !== keys.join()) problems.push(`prediction ${n} has the levels ${Object.keys(q).join()}, not ${keys.join()}`);
    for (const k of keys) {
      const row = q[k];
      if (!Array.isArray(row) || row.length !== steps) { problems.push(`prediction ${n} level ${k} does not hold ${steps} values`); return; }
      if (!row.every((v) => typeof v === 'number' && Number.isFinite(v))) { problems.push(`prediction ${n} level ${k} holds a value that is not a finite number`); return; }
    }
    for (let s = 0; s < steps; s += 1) {
      for (let k = 1; k < keys.length; k += 1) {
        if (q[keys[k - 1]][s] > q[keys[k]][s]) { problems.push(`prediction ${n} step ${s + 1}: level ${keys[k - 1]} is above level ${keys[k]}`); return; }
      }
    }
  });
  return problems;
}

/** Splits into pieces of at most `size`, in order. */
export function chunks(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

export function median(xs) {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

// A small seeded generator, so that every run sends the same series.
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A price-like series: it holds its value for some hours and then moves a little. */
export function priceLike(seed, steps = CONTEXT_STEPS) {
  const rnd = seeded(seed);
  let v = 0.2 + rnd() * 0.6;
  const out = [];
  for (let i = 0; i < steps; i += 1) {
    if (rnd() < 0.15) v = Math.max(0.01, v * (1 + (rnd() - 0.5) * 0.04));
    out.push(Math.round(v * 10000) / 10000);
  }
  return out;
}

/** A score-like series: whole numbers from 1 to 10 that change now and then. */
export function scoreLike(seed, steps = CONTEXT_STEPS) {
  const rnd = seeded(seed);
  let v = 3 + Math.floor(rnd() * 6);
  const out = [];
  for (let i = 0; i < steps; i += 1) {
    if (rnd() < 0.05) v = Math.min(10, Math.max(1, v + (rnd() < 0.5 ? -1 : 1)));
    out.push(v);
  }
  return out;
}

const iso = (sec) => new Date(sec * 1000).toISOString();

function body(series, batch) {
  return JSON.stringify({
    inputs: series.map((s) => ({ target: s.values, item_id: s.id, start: iso(s.start) })),
    parameters: { prediction_length: PREDICTION_STEPS, freq: '1h', quantile_levels: QUANTILES, batch_size: batch },
  });
}

function makeClient(url, timeoutSec) {
  const base = url.replace(/\/+$/, '');
  return {
    async ready() {
      const res = await fetch(`${base}/readyz`, { signal: AbortSignal.timeout(10_000) });
      return { status: res.status, body: await res.json().catch(() => null) };
    },
    /** One POST /predict: status, the parsed answer (or null), sizes and the delay. No retry. */
    async predict(series, batch) {
      const text = body(series, batch);
      const started = performance.now();
      try {
        const res = await fetch(`${base}/predict`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: text,
          signal: AbortSignal.timeout(timeoutSec * 1000),
        });
        const raw = await res.text();
        const ms = performance.now() - started;
        let answer = null;
        try { answer = JSON.parse(raw); } catch { /* reported as answer: null */ }
        return { status: res.status, answer, requestBytes: Buffer.byteLength(text), responseBytes: Buffer.byteLength(raw), ms };
      } catch (e) {
        return { status: 0, answer: null, requestBytes: Buffer.byteLength(text), responseBytes: 0, ms: performance.now() - started, error: String(e?.name ?? e) };
      }
    },
  };
}

const say = (line) => console.log(JSON.stringify(line));
const round = (v, d = 0) => (v == null ? null : Math.round(v * 10 ** d) / 10 ** d);
const START = 1_795_000_000 - (1_795_000_000 % HOUR);

async function caseShape(client) {
  const series = [
    { id: 'p|ap-northeast-2|g6.xlarge|ap-northeast-2a', start: START, values: priceLike(1) },
    { id: 's|ap-northeast-2|g6.xlarge', start: START + HOUR, values: scoreLike(2) },
  ];
  const r = await client.predict(series, 256);
  const contract = JSON.parse(readFileSync(join(CONTRACT, 'predict-response.json'), 'utf8'));
  const problems = r.status === 200 ? answerProblems(r.answer, series.map((s) => s.id)) : [`status ${r.status}`];
  if (r.answer && Object.keys(r.answer).sort().join() !== Object.keys(contract).sort().join()) {
    problems.push(`the answer has the fields ${Object.keys(r.answer).sort().join()}, the contract ${Object.keys(contract).sort().join()}`);
  }
  const first = r.answer?.predictions?.[0];
  if (first && Object.keys(first).sort().join() !== Object.keys(contract.predictions[0]).sort().join()) {
    problems.push(`a prediction has the fields ${Object.keys(first).sort().join()}, the contract ${Object.keys(contract.predictions[0]).sort().join()}`);
  }
  const ready = await client.ready();
  const sample = (p) => (p ? Object.fromEntries(Object.entries(p.quantiles ?? {}).map(([k, v]) => [k, [v[0], v[23], v[167]].map((x) => round(x, 4))])) : null);
  say({
    case: 'shape', status: r.status, ms: round(r.ms), model: r.answer?.model ?? null, problems,
    lastValues: series.map((s) => s.values.at(-1)),
    steps1_24_168: (r.answer?.predictions ?? []).map(sample),
    readyz: ready,
  });
  return problems.length === 0;
}

async function caseShort(client) {
  const short = { id: 'short', start: START, values: [0.5, 0.5, 0.4, 0.4] };
  const usable = { id: 'usable', start: START, values: priceLike(3) };
  const alone = await client.predict([short], 256);
  const beside = await client.predict([usable, short], 256);
  const line = (r) => ({ status: r.status, error: r.answer?.error?.code ?? null, item_id: r.answer?.error?.item_id ?? null, predictions: r.answer?.predictions?.length ?? 0 });
  say({ case: 'short', alone: line(alone), beside: line(beside) });
  return alone.status === 400 && beside.status === 400;
}

async function caseFlat(client) {
  const series = [{ id: 'flat', start: START, values: new Array(CONTEXT_STEPS).fill(0.3125) }];
  const r = await client.predict(series, 256);
  const problems = r.status === 200 ? answerProblems(r.answer, ['flat']) : [`status ${r.status}`];
  const q = r.answer?.predictions?.[0]?.quantiles ?? {};
  const range = (row) => (Array.isArray(row) ? [round(Math.min(...row), 6), round(Math.max(...row), 6)] : null);
  say({ case: 'flat', status: r.status, error: r.answer?.error?.code ?? null, ms: round(r.ms), problems, minMax: Object.fromEntries(Object.entries(q).map(([k, v]) => [k, range(v)])) });
  return problems.length === 0;
}

async function caseSize(client, sizes, batches, runs) {
  let ok = true;
  for (const batch of batches) {
    for (const size of sizes) {
      const series = Array.from({ length: size }, (_, n) => ({ id: `size-${n}`, start: START, values: n % 8 === 7 ? scoreLike(100 + n) : priceLike(100 + n) }));
      const delays = [];
      let last = null;
      const problems = [];
      for (let run = 0; run < runs; run += 1) {
        last = await client.predict(series, Math.min(batch, size));
        delays.push(last.ms);
        if (last.status !== 200) { problems.push(`run ${run + 1}: status ${last.status} ${last.answer?.error?.code ?? last.error ?? ''}`.trim()); break; }
        if (run === 0) problems.push(...answerProblems(last.answer, series.map((s) => s.id)));
      }
      const ready = await client.ready();
      const gpu = ready.body?.gpu ?? null;
      say({
        case: 'size', series: size, batch: Math.min(batch, size), requestBytes: last.requestBytes, responseBytes: last.responseBytes,
        ms: delays.map((d) => round(d)), medianMs: round(median(delays)), maxMs: round(Math.max(...delays)),
        memoryPeakMb: gpu?.memory_peak_mb ?? null, memoryTotalMb: gpu?.memory_total_mb ?? null, problems,
      });
      if (problems.length > 0) { ok = false; break; }
    }
  }
  return ok;
}

async function casePass(client, opts) {
  const { awsStores, readJsonGz, snapshotKey, priceSeriesPk, scoreSeriesPk } = await import('@spot-monitor/store');
  const { REGIONS, HOME_REGION, REGION_SCORE_KEY, dayKey } = await import('@spot-monitor/shared');
  const bucket = process.env.BUCKET_NAME;
  const table = process.env.TABLE_NAME;
  if (!bucket || !table) throw new Error('pass needs BUCKET_NAME and TABLE_NAME');
  const stores = awsStores({ region: process.env.AWS_REGION ?? HOME_REGION, bucket, table });
  const asOf = Math.floor(Date.now() / 1000 / HOUR) * HOUR;
  const fromDay = dayKey(asOf - RETENTION_DAYS * 86400);
  const toDay = dayKey(asOf);

  async function read(pk) {
    const days = await stores.table.queryDays(pk, fromDay, toDay);
    return days.flatMap((d) => d.points);
  }
  /** Runs `job` over the list with at most `width` at once, in order of the list. */
  async function pool(list, width, job) {
    const out = new Array(list.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(width, list.length) }, async () => {
      while (next < list.length) { const i = next; next += 1; out[i] = await job(list[i]); }
    }));
    return out;
  }

  const started = performance.now();
  const total = { regions: [], requests: 0, failed: 0, delays: [], readMs: 0, predictMs: 0 };
  for (const { code: region } of REGIONS) {
    const snapshot = await readJsonGz(stores.objects, snapshotKey(region));
    if (!snapshot) { say({ case: 'pass', region, problem: 'no snapshot' }); total.failed += 1; continue; }
    const targets = [];
    for (const t of [...snapshot.types].sort((a, b) => (a.type < b.type ? -1 : a.type > b.type ? 1 : 0))) {
      for (const az of [...t.azs].sort((a, b) => (a.az < b.az ? -1 : a.az > b.az ? 1 : 0))) {
        if (az.spot == null) continue;
        targets.push({ kind: 'price', id: `p|${region}|${t.type}|${az.az}`, pk: priceSeriesPk(region, t.type, az.az) });
      }
    }
    const prices = targets.length;
    for (const configId of Object.keys(snapshot.scoreConfigs ?? {}).sort()) {
      targets.push({ kind: 'score', id: `s|${region}|${configId}`, pk: scoreSeriesPk(region, configId, REGION_SCORE_KEY) });
    }
    const readStarted = performance.now();
    const grids = await pool(targets, opts.readers, async (t) => ({ ...t, grid: hourlyGrid(await read(t.pk), asOf) }));
    const readMs = performance.now() - readStarted;
    total.readMs += readMs;

    const line = { case: 'pass', region, priceSeries: prices, scoreSeries: targets.length - prices, readMs: round(readMs) };
    const predictStarted = performance.now();
    for (const kind of ['price', 'score']) {
      const usable = grids.filter((g) => g.kind === kind && g.grid);
      const steps = usable.map((g) => g.grid.values.length);
      line[`${kind}Short`] = grids.filter((g) => g.kind === kind && !g.grid).length;
      line[`${kind}MedianSteps`] = median(steps);
      line[`${kind}FullSteps`] = steps.filter((s) => s === CONTEXT_STEPS).length;
      let answered = 0;
      let wrong = 0;
      for (const piece of chunks(usable, opts.chunk)) {
        const series = piece.map((g) => ({ id: g.id, start: g.grid.start, values: g.grid.values }));
        const r = await client.predict(series, Math.min(opts.batch, series.length));
        total.requests += 1;
        total.delays.push(r.ms);
        if (r.status !== 200) { total.failed += 1; say({ case: 'pass', region, kind, problem: `status ${r.status} ${r.answer?.error?.code ?? r.error ?? ''}`.trim(), series: series.length, ms: round(r.ms) }); continue; }
        answered += r.answer?.predictions?.length ?? 0;
        wrong += answerProblems(r.answer, series.map((s) => s.id)).length;
      }
      line[`${kind}Answered`] = answered;
      line[`${kind}Problems`] = wrong;
    }
    line.predictMs = round(performance.now() - predictStarted);
    total.predictMs += performance.now() - predictStarted;
    total.regions.push(region);
    say(line);
  }
  const totalMs = performance.now() - started;
  say({
    case: 'pass', asOf, chunk: opts.chunk, batch: opts.batch, requests: total.requests, failedRequests: total.failed,
    totalSec: round(totalMs / 1000, 1), readSec: round(total.readMs / 1000, 1), predictSec: round(total.predictMs / 1000, 1),
    medianRequestMs: round(median(total.delays)), maxRequestMs: total.delays.length ? round(Math.max(...total.delays)) : null,
  });
  return total.failed === 0;
}

async function main(argv) {
  const value = (name, fallback) => {
    const i = argv.indexOf(name);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
  };
  const numbers = (text) => text.split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0);
  const url = value('--url', '');
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(url)) {
    console.error('--url must be a local port-forward address such as http://127.0.0.1:18080');
    return 2;
  }
  const cases = value('--cases', 'shape,short,flat').split(',');
  const known = ['shape', 'short', 'flat', 'size', 'pass'];
  const unknown = cases.filter((c) => !known.includes(c));
  if (unknown.length > 0) { console.error(`unknown case: ${unknown.join(', ')} (known: ${known.join(', ')})`); return 2; }
  const client = makeClient(url, Number(value('--timeout', '120')));
  const ready = await client.ready().catch((e) => ({ status: 0, body: String(e?.name ?? e) }));
  if (ready.status !== 200) { say({ case: 'readyz', ...ready }); console.error('the serving server is not ready at --url'); return 1; }

  let ok = true;
  for (const name of cases) {
    if (name === 'shape') ok = (await caseShape(client)) && ok;
    if (name === 'short') ok = (await caseShort(client)) && ok;
    if (name === 'flat') ok = (await caseFlat(client)) && ok;
    if (name === 'size') ok = (await caseSize(client, numbers(value('--sizes', '128,256,512,1024')), numbers(value('--batches', '256')), Number(value('--runs', '3')))) && ok;
    if (name === 'pass') ok = (await casePass(client, { chunk: Number(value('--chunk', '256')), batch: Number(value('--batch', '256')), readers: Number(value('--readers', '16')) })) && ok;
  }
  return ok ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.error(String(e?.message ?? e)); process.exit(1); });
}
