import { AsyncLocalStorage } from 'node:async_hooks';
import { AnthropicBedrock } from '@anthropic-ai/bedrock-sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import type { ForecastExplanation } from '@spot-monitor/shared';
import type { ExplainInput } from './input.js';

// The explanation of a forecast. The numbers come from the forecast model; the model asked here
// only says in sentences what they mean and recommends one AZ by price. An answer is used only
// when it passes every check below: nothing else is stored or shown.

export const EXPLAIN_MODEL = 'global.anthropic.claude-sonnet-5-6';
export const EXPLAIN_MAX_TOKENS = 4000;
/** One request, no retry. */
export const EXPLAIN_TIMEOUT_MS = 40_000;
/** The longest summary and the longest grounds, in characters, in either language. */
export const SUMMARY_MAX = 120;
export const RATIONALE_MAX = 400;
export type Effort = 'low' | 'medium' | 'high';
/** What the measurement chose: the lowest level whose answers passed every check and agreed with the input. */
export const DEFAULT_EFFORT: Effort = 'medium';

/** The effort FORECAST_EFFORT names, the default when it is not set. Throws on any other value. */
export function effortOf(value: string | undefined): Effort {
  if (value === undefined || value === '') return DEFAULT_EFFORT;
  if (value === 'low' || value === 'medium' || value === 'high') return value;
  throw new Error(`FORECAST_EFFORT must be low, medium or high, not ${JSON.stringify(value.slice(0, 20))}`);
}

const Text = z.object({ ko: z.string(), en: z.string() });
export const ExplanationSchema = z.object({
  recommendedAz: z.string(),
  confidence: z.enum(['high', 'medium', 'low']),
  summary: Text,
  rationale: Text,
});
type Explanation = z.infer<typeof ExplanationSchema>;

export type ExplainCheck = 'az' | 'digits' | 'length' | 'wording';
export type ExplainFailure = 'refusal' | 'parse' | ExplainCheck | 'timeout' | 'api';
export type ExplainResult =
  | { ok: true; value: Omit<ForecastExplanation, 'madeAt' | 'basedOn'>; usage: { input: number; output: number } }
  /** `billed` is false only when it is known that no tokens were used. */
  | { ok: false; reason: ExplainFailure; billed: boolean };

export interface Explainer {
  explain(input: ExplainInput): Promise<ExplainResult>;
}

const SYSTEM = `You write the short explanation shown under a Spot price forecast on a dashboard of Amazon EC2 Spot Instances. A time-series model has already produced the numbers. Your part is to say in plain words what they mean for someone choosing an Availability Zone (AZ), and to recommend one AZ.

The user message is one JSON object about one instance type in one Region:
- azs: one entry per AZ. "last" is the Spot price now in USD per hour. "h24" and "h7d" are the forecast 24 hours and 7 days ahead as three values: a low estimate, the median and a high estimate. "direction24" and "direction7d" say whether the median leaves a narrow band around the price now. "savingsPct" is the discount against On-Demand now. "historyDays" is how many days of history the forecast model read. "stats" describes the last 90 days: lowest, highest and average price, the change over 7 and 30 days in percent, and how many times the price changed in 30 days.
- score: the placement score of the Region, from 1 to 10 (higher means a Spot request is more likely to succeed), with the same two forecasts. It is one value for the Region, not one per AZ. It is null when there is none.
- interruption: how often Spot Instances of this type were interrupted in the Region over the last month, as a range. It is also one value for the Region.
- accuracy: how far earlier forecasts were from what happened. "mape" is the error of the median in percent, "mapePrev" the error of assuming that the price does not change, "hitRate" the share of actual values that fell between the low and the high estimate (0.8 is expected), "n" the number of samples, and "scope" whether the samples are of this series or of its group.

Return these fields:
- recommendedAz: the "az" of one entry of azs, copied exactly. Recommend by price: normally the AZ with the lowest 24-hour median. Prefer another one only when the JSON gives a reason, such as a clearly lower 7-day median, or a much wider range or very little history for the cheapest one. Interruption and placement score cannot tell AZs apart, so they do not decide the AZ.
- confidence: high, medium or low: how far the forecast can be relied on. Narrow ranges, long history and small past errors raise it. Wide ranges, less than 14 days of history, few samples, or a median error no better than assuming no change lower it.
- summary: one sentence of at most ${SUMMARY_MAX} characters, in Korean (ko) and in English (en): which AZ, and why.
- rationale: at most three short sentences, in Korean and in English: how the recommended AZ compares with the others in the forecast, what the recent price or the score and interruption range of the Region add, and what limits the forecast. An answer whose rationale is longer than ${RATIONALE_MAX} characters in either language is thrown away, and English runs long: keep the English rationale under 50 words and the Korean one under 250 characters.

How to write:
- Everything about the future is an estimate, and the text says so: "추정" in Korean, "estimated" or "estimate" in English. Promise no outcome: the words 보장, 확실 and 반드시 (also inside longer words such as 불확실) and "guarantee" are never used. To say that a forecast is unsure, say that its range is wide.
- Write no numbers. The screen shows every number next to your text, and a number in a sentence that differs from it by rounding would confuse the reader. Describe sizes in words (slightly lower, about the same, the widest range; 소폭 낮음, 거의 같음), and spell counts as words (two AZs, 두 AZ). The only digits allowed are those inside AZ names, the Region name, the instance type, the GPU name, and the periods 24시간, 7일, 90일 in Korean and 24 hours, 7 days, 90 days in English.
- That rule covers the days of history too: say that a history is short or long, not how many days it has. Write every AZ name in full, never a short form of it.
- Say "median" (중앙값) and "range" (범위), not P10, P50 or P90.
- Compare exactly. When the recommended AZ does not have the lowest 24-hour median of all, do not call it the lowest: say what it is the lowest among, or that it is the next lowest, the same way in both languages.
- Use only what the JSON says. Add nothing about AWS capacity, events or other instance types.
- Korean: polite formal sentences ending in -습니다, in plain words, with "권고" for recommending and "선택" for choosing. Korean words for the terms of the JSON: Region is 리전, history is 이력, interruption is 중단 빈도, discount is 할인율. Keep "placement score", Spot, On-Demand and AZ in Latin letters as they are (never 배치 점수, 확보 점수 or 온디맨드). Apart from those and the names of AZs, the Region, the instance type and the GPU, write no English word in a Korean sentence. English: plain sentences. Both languages say the same thing, and the summary in each language has the word 추정 or "estimated".`;

const length = (text: string): number => [...text].length;
const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A name of the prompt that has a digit and is no number. */
const PRODUCT_NAMES = ['EC2'];
/**
 * The periods the prompt and the input name: the two horizons (24 hours, 7 days), the history
 * under which a forecast is a reference (14 days), the windows of the price statistics (7, 30 and
 * 90 days) and the month of the interruption range. A week and a month are the same periods in
 * other words. No other length passes.
 */
const PERIODS = [
  /(?<![0-9.])24\s?시간/g,
  /(?<![0-9.])(?:7|14|30|90)\s?일/g,
  /(?<![0-9.])1\s?(?:주일|주|개월|달(?!러))/g,
  /(?<![0-9.])24[\s-]?hours?/gi,
  /(?<![0-9.])(?:7|14|30|90)[\s-]?days?/gi,
  /(?<![0-9.])1[\s-]?(?:weeks?|months?)/gi,
];
/** The levels the prompt names: the share of values expected inside the range (0.8, as a percentage) and the scale of the score. */
const LEVELS = [/(?<![0-9.])80\s?(?:%|퍼센트|percent)/gi, /(?<![0-9.])1\s?(?:~|-|–|to|에서|부터)\s?10(?![0-9.]|\s?%)/gi];

/** The interruption range of the input (such as 5-10%), as one range or as its two ends, each a percentage. */
function interruptionForms(label: string | null): RegExp[] {
  const ends = label?.match(/[0-9]+/g) ?? [];
  const percent = '\\s?(?:%|퍼센트|percent)';
  const forms: RegExp[] = [];
  if (ends.length === 2) forms.push(new RegExp(`(?<![0-9.])${ends[0]}\\s?%?\\s?(?:-|~|–|to|에서)\\s?${ends[1]}${percent}`, 'gi'));
  for (const end of ends) forms.push(new RegExp(`(?<![0-9.])${end}${percent}`, 'gi'));
  return forms;
}
const PROMISE = /보장|확실|반드시|guarantee/i;
/**
 * Ways of saying that nothing is promised, which hold a word of PROMISE: that a forecast is
 * uncertain, that something is not certain, that nothing is guaranteed. They are taken out before
 * the promise is looked for, so a promise that stands next to one is still found. A caveat that
 * is itself denied (불확실성이 없습니다, 불확실하지는 않습니다, 불확실성이 전혀 없습니다) is a promise and is left
 * in: 불확실 counts as a caveat only when no denial follows it in its own clause, which ends at the
 * sentence, at a comma or at 지만 (불확실하지만 … 않을 수 있습니다 is a caveat; 불확실하지만은 않습니다 is a denial).
 */
const CAVEATS = [
  /불확실(?!(?:(?!지만(?!은))[^.!?,])*(?:없|않|아니|아닌|아닙|사라))/g,
  /(?<!불)확실(?:하지|하지는|하진|치|치는)\s?(?:않|못)/g,
  /(?<!불)확실하다고\s?(?:(?:말|단정)?할\s?수(?:는)?\s?없|(?:보기|말하기|하기)(?:는)?\s?어렵)/g,
  /보장(?:하지|하지는|하진|되지|되지는|되진)\s?(?:않|못)/g,
  /보장(?:할|될)\s?수(?:는)?\s?없/g,
  /보장(?:은|이)\s?(?:없|아닙니다|아니)/g,
  /\b(?:not|never|no|cannot|can't|can not|doesn't|does not|don't|do not|isn't|is not|aren't|are not|without)\s+(?:a\s+|any\s+|be\s+)?guarantee(?:d|s)?\b/gi,
];
/** True when the text promises an outcome: a word of PROMISE outside a caveat. */
function promises(text: string): boolean {
  let rest = text;
  for (const caveat of CAVEATS) rest = rest.replace(caveat, ' ');
  return PROMISE.test(rest);
}

/** True when the text has a digit outside the names of the input and the prompt, and the periods and levels they name. */
function hasNumber(text: string, input: ExplainInput): boolean {
  // names with a letter and a digit, such as L4 of "1 x NVIDIA L4"
  const gpu = (input.spec.gpu ?? '').split(/\s+/).filter((word) => /[A-Za-z]/.test(word) && /[0-9]/.test(word));
  const names = [...input.azs.map((a) => a.az), input.region, input.type, input.type.split('.')[0] ?? '', ...gpu, ...PRODUCT_NAMES]
    .filter((name) => name !== '')
    .sort((a, b) => b.length - a.length);
  let rest = text;
  for (const name of names) rest = rest.replace(new RegExp(`(?<![A-Za-z0-9])${escape(name)}(?![A-Za-z0-9])`, 'g'), ' ');
  for (const form of [...interruptionForms(input.interruption), ...LEVELS, ...PERIODS]) rest = rest.replace(form, ' ');
  return /[0-9０-９]/.test(rest);
}

/** What is wrong with an answer of the right shape, or null. */
export function checkExplanation(input: ExplainInput, out: Explanation): ExplainCheck | null {
  if (!input.azs.some((a) => a.az === out.recommendedAz)) return 'az';
  const summaries = [out.summary.ko, out.summary.en];
  const rationales = [out.rationale.ko, out.rationale.en];
  const texts = [...summaries, ...rationales];
  if (texts.some((t) => t.trim() === '')) return 'length';
  if (summaries.some((t) => length(t) > SUMMARY_MAX) || rationales.some((t) => length(t) > RATIONALE_MAX)) return 'length';
  if (texts.some((t) => hasNumber(t, input))) return 'digits';
  if (texts.some(promises)) return 'wording';
  return null;
}

// Whether the request of the call in progress left this process. A call that failed before that
// used no tokens; after it, only an error status says for sure that it used none.
const sending = new AsyncLocalStorage<{ sent: boolean }>();
/** Called when the request of the explanation in progress is handed to the network. */
export function noteSent(): void {
  const call = sending.getStore();
  if (call) call.sent = true;
}

const Answer = z.object({
  stop_reason: z.string().nullable(),
  parsed_output: z.unknown(),
  usage: z.object({ input_tokens: z.number(), output_tokens: z.number() }),
});

/**
 * What Bedrock says in a 400 when the model wrote an answer that never matched the schema. The
 * status and the type of the error are those of a bad request, so only the text tells them apart.
 */
const SCHEMA_FAILED = /could not be completed to match the schema/i;

function failureOf(error: unknown, sent: boolean): ExplainResult {
  const E = AnthropicBedrock;
  if (error instanceof E.APIConnectionTimeoutError) return { ok: false, reason: 'timeout', billed: true };
  // the model has written an answer, so tokens were used: the call stays counted
  if (error instanceof E.BadRequestError && SCHEMA_FAILED.test(error.message)) return { ok: false, reason: 'parse', billed: true };
  // any other error status: the request was refused or failed, and nothing is charged
  if (error instanceof E.APIError && typeof error.status === 'number') return { ok: false, reason: 'api', billed: false };
  // not an API error: the answer arrived and its text was not JSON of the schema
  if (sent && error instanceof E.AnthropicError && !(error instanceof E.APIError)) return { ok: false, reason: 'parse', billed: true };
  return { ok: false, reason: 'api', billed: sent };
}

function resultOf(input: ExplainInput, response: unknown): ExplainResult {
  const answer = Answer.safeParse(response);
  if (!answer.success) return { ok: false, reason: 'parse', billed: true };
  if (answer.data.stop_reason === 'refusal') return { ok: false, reason: 'refusal', billed: true };
  // anything but a finished answer, such as one cut off at the token limit
  if (answer.data.stop_reason !== 'end_turn') return { ok: false, reason: 'parse', billed: true };
  const parsed = ExplanationSchema.safeParse(answer.data.parsed_output);
  if (!parsed.success) return { ok: false, reason: 'parse', billed: true };
  const value: Explanation = {
    recommendedAz: parsed.data.recommendedAz,
    confidence: parsed.data.confidence,
    summary: { ko: parsed.data.summary.ko.trim(), en: parsed.data.summary.en.trim() },
    rationale: { ko: parsed.data.rationale.ko.trim(), en: parsed.data.rationale.en.trim() },
  };
  const wrong = checkExplanation(input, value);
  if (wrong) return { ok: false, reason: wrong, billed: true };
  return { ok: true, value, usage: { input: answer.data.usage.input_tokens, output: answer.data.usage.output_tokens } };
}

/**
 * Asks Sonnet 5.6 on Bedrock for the explanation: one request with structured output, no retry.
 * No other model is asked, so a refusal is a failure. `client` is for tests.
 */
export function makeBedrockExplainer(o: {
  region: string;
  effort: Effort;
  timeoutMs?: number;
  client?: { messages: { parse(body: object, options?: object): Promise<unknown> } };
}): Explainer {
  const client =
    o.client ??
    new AnthropicBedrock({
      awsRegion: o.region,
      fetch: (url, init) => {
        noteSent();
        return fetch(url, init);
      },
    });
  const timeout = o.timeoutMs ?? EXPLAIN_TIMEOUT_MS;
  return {
    explain(input) {
      const call = { sent: false };
      return sending.run(call, async (): Promise<ExplainResult> => {
        let timer: NodeJS.Timeout | undefined;
        // the SDK's timeout ends at the response headers; this one also ends a body that does not arrive
        const late = new Promise<'late'>((resolve) => {
          timer = setTimeout(() => resolve('late'), timeout + 250);
        });
        try {
          const request = client.messages.parse(
            {
              model: EXPLAIN_MODEL,
              max_tokens: EXPLAIN_MAX_TOKENS,
              system: SYSTEM,
              messages: [{ role: 'user', content: JSON.stringify(input) }],
              output_config: { effort: o.effort, format: zodOutputFormat(ExplanationSchema) },
            },
            { timeout, maxRetries: 0 },
          );
          request.catch(() => {});
          const response = await Promise.race([request, late]);
          if (response === 'late') return { ok: false, reason: 'timeout', billed: true };
          return resultOf(input, response);
        } catch (error) {
          return failureOf(error, call.sent);
        } finally {
          clearTimeout(timer);
        }
      });
    },
  };
}

/**
 * The explainer of local runs and tests: no model is called. It recommends the AZ with the
 * lowest 24-hour median, as `lowestAz` does, in fixed sentences.
 */
export function fixedExplainer(): Explainer {
  return {
    async explain(input) {
      const mid24 = (a: ExplainInput['azs'][number]): number => a.h24[1] ?? Number.POSITIVE_INFINITY;
      const best = [...input.azs].sort((a, b) => mid24(a) - mid24(b) || a.last - b.last || (a.az < b.az ? -1 : a.az > b.az ? 1 : 0))[0];
      if (!best) return { ok: false, reason: 'az', billed: false };
      return {
        ok: true,
        value: {
          recommendedAz: best.az,
          confidence: 'medium',
          summary: {
            ko: `${best.az}의 24시간 뒤 추정 중앙값이 가장 낮습니다.`,
            en: `${best.az} has the lowest estimated median 24 hours ahead.`,
          },
          rationale: {
            ko: '로컬 실행에서 쓰는 고정 문장입니다. 모델을 호출하지 않았고 AZ별 추정 중앙값만 비교했습니다.',
            en: 'A fixed text for local runs. No model was called: only the estimated medians of the AZs were compared.',
          },
        },
        usage: { input: 0, output: 0 },
      };
    },
  };
}
