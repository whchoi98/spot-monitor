#!/usr/bin/env node
// Measures the explanation call of a forecast (packages/forecast) against Bedrock: for each
// effort level, the delay, the tokens, the stop reason and whether the answer passed the checks.
// A measurement script: it is not part of an image and no test, dev server or job runs it.
// Each run is one billed request: the script refuses more than 30 in one go.
//
//   node scripts/explain-check.mjs --efforts low,medium,high --runs 3 [--region ap-northeast-2] [--timeout 40]
//        (after `npm run build`; the AWS credentials of the shell)
//
// It sends one fixed input: a GPU type with four AZs, of which the cheapest has little history
// and the widest range. Every line it prints is JSON; the last one is the summary per effort.
import { AnthropicBedrock } from '@anthropic-ai/bedrock-sdk';
import { checkExplanation, makeBedrockExplainer, noteSent } from '../packages/forecast/dist/index.js';

const MAX_CALLS = 30;
const EFFORTS = ['low', 'medium', 'high'];

function option(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : (process.argv[i + 1] ?? fallback);
}
const efforts = option('efforts', 'low,medium,high').split(',').map((e) => e.trim()).filter(Boolean);
const runs = Number(option('runs', '3'));
const region = option('region', process.env.AWS_REGION ?? 'ap-northeast-2');
const timeoutMs = Number(option('timeout', '40')) * 1000;
if (efforts.some((e) => !EFFORTS.includes(e)) || !Number.isInteger(runs) || runs < 1 || !(timeoutMs > 0)) {
  console.error('usage: explain-check.mjs --efforts low,medium,high --runs 3 [--region <region>] [--timeout <seconds>]');
  process.exit(2);
}
if (efforts.length * runs > MAX_CALLS) {
  console.error(`${efforts.length * runs} calls asked, ${MAX_CALLS} at most`);
  process.exit(2);
}

const stats = (min90, max90, avg90, change7dPct, change30dPct, changes30d) => ({ min90, max90, avg90, change7dPct, change30dPct, changes30d });
/** The fixed input. The lowest 24-hour median is in 2c, which has 9 days of history and the widest range; 2a is next. */
export const INPUT = {
  type: 'g6.xlarge',
  region: 'ap-northeast-2',
  spec: { vcpu: 4, memGiB: 16, gpu: '1 x NVIDIA L4' },
  onDemand: 0.9896,
  interruption: '5-10%',
  score: { last: 7, h24: [6, 7, 8], h7d: [5, 7, 9], historyDays: 1 },
  azs: [
    { az: 'ap-northeast-2a', last: 0.3105, savingsPct: 68.6, historyDays: 90, stats: stats(0.295, 0.342, 0.3144, -1.2, 2.4, 41), h24: [0.301, 0.3098, 0.326], h7d: [0.289, 0.312, 0.351], direction24: 'flat', direction7d: 'flat' },
    { az: 'ap-northeast-2b', last: 0.3342, savingsPct: 66.2, historyDays: 90, stats: stats(0.318, 0.371, 0.3391, 0.6, 3.1, 38), h24: [0.3205, 0.333, 0.3512], h7d: [0.305, 0.3365, 0.389], direction24: 'flat', direction7d: 'flat' },
    { az: 'ap-northeast-2c', last: 0.2987, savingsPct: 69.8, historyDays: 9, stats: stats(0.2901, 0.3312, 0.3046, -3.4, null, 17), h24: [0.285, 0.3012, 0.339], h7d: [0.261, 0.3105, 0.398], direction24: 'flat', direction7d: 'up' },
    { az: 'ap-northeast-2d', last: 0.3251, savingsPct: 67.1, historyDays: 90, stats: stats(0.309, 0.36, 0.3287, 0.3, 1.8, 35), h24: [0.3142, 0.3247, 0.3401], h7d: [0.2995, 0.3262, 0.3702], direction24: 'flat', direction7d: 'flat' },
  ],
  accuracy: [
    { horizon: '24h', scope: 'group', n: 5200, backtestN: 5200, mape: 2.1, mapePrev: 2.4, mapeAvg7: 3.9, hitRate: 0.76 },
    { horizon: '7d', scope: 'group', n: 5200, backtestN: 5200, mape: 6.8, mapePrev: 6.5, mapeAvg7: 7.2, hitRate: 0.71 },
  ],
};

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length === 0 ? null : sorted[Math.floor((sorted.length - 1) / 2)];
};

// the client the explainer makes for itself, with what each answer said recorded on the way
const real = new AnthropicBedrock({
  awsRegion: region,
  fetch: (url, init) => {
    noteSent();
    return fetch(url, init);
  },
});
let seen = null;
const client = {
  messages: {
    async parse(body, options) {
      seen = { started: performance.now() };
      try {
        const response = await real.messages.parse(body, options);
        seen = { ...seen, ms: performance.now() - seen.started, stop: response.stop_reason, input: response.usage.input_tokens, output: response.usage.output_tokens, parsed: response.parsed_output };
        return response;
      } catch (error) {
        seen = { ...seen, ms: performance.now() - seen.started, error: `${error?.constructor?.name ?? 'Error'}${error?.status ? ` ${error.status}` : ''}: ${String(error?.message ?? error).slice(0, 300)}` };
        throw error;
      }
    },
  },
};

const summary = [];
for (const effort of efforts) {
  const explainer = makeBedrockExplainer({ region, effort, timeoutMs, client });
  const rows = [];
  for (let run = 1; run <= runs; run++) {
    seen = null;
    const result = await explainer.explain(INPUT);
    const row = {
      effort,
      run,
      ms: seen?.ms == null ? null : Math.round(seen.ms),
      stop: seen?.stop ?? null,
      inputTokens: seen?.input ?? null,
      outputTokens: seen?.output ?? null,
      ok: result.ok,
      reason: result.ok ? null : result.reason,
      billed: result.ok ? true : result.billed,
      // what the checks say about an answer that was refused for its content
      check: seen?.parsed && typeof seen.parsed === 'object' && seen.parsed.summary && seen.parsed.rationale ? checkExplanation(INPUT, seen.parsed) : null,
      chars: seen?.parsed?.summary && seen?.parsed?.rationale ? [seen.parsed.summary.ko, seen.parsed.summary.en, seen.parsed.rationale.ko, seen.parsed.rationale.en].map((t) => [...String(t)].length) : null,
      answer: result.ok ? result.value : (seen?.parsed ?? null),
      error: seen?.error ?? null,
    };
    rows.push(row);
    console.log(JSON.stringify(row));
  }
  const timed = rows.filter((r) => r.ms != null);
  summary.push({
    effort,
    valid: `${rows.filter((r) => r.ok).length}/${rows.length}`,
    reasons: rows.filter((r) => !r.ok).map((r) => r.reason),
    msMedian: median(timed.map((r) => r.ms)),
    msMax: timed.length ? Math.max(...timed.map((r) => r.ms)) : null,
    inputTokens: median(rows.filter((r) => r.inputTokens != null).map((r) => r.inputTokens)),
    outputTokensMedian: median(rows.filter((r) => r.outputTokens != null).map((r) => r.outputTokens)),
    outputTokensMax: rows.some((r) => r.outputTokens != null) ? Math.max(...rows.filter((r) => r.outputTokens != null).map((r) => r.outputTokens)) : null,
    recommended: rows.filter((r) => r.ok).map((r) => r.answer.recommendedAz),
    confidence: rows.filter((r) => r.ok).map((r) => r.answer.confidence),
  });
}
console.log(JSON.stringify({ region, runs, inputChars: JSON.stringify(INPUT).length, summary }));
