import { AnthropicBedrock } from '@anthropic-ai/bedrock-sdk';
import { describe, expect, it } from 'vitest';
import { DEFAULT_EFFORT, EXPLAIN_MODEL, ExplanationSchema, checkExplanation, effortOf, fixedExplainer, makeBedrockExplainer, noteSent } from './explain.js';
import type { ExplainResult } from './explain.js';
import { buildExplainInput } from './input.js';
import { SPEC, summaryOf } from './testing/fixtures.js';

const NAMES = ['ap-northeast-2a', 'ap-northeast-2b', 'ap-northeast-2c', 'ap-northeast-2d'];
const input = buildExplainInput({ summary: summaryOf(NAMES), spec: SPEC, onDemand: 1.2021, interruption: 1, stats: {} });

const good = {
  recommendedAz: 'ap-northeast-2a',
  confidence: 'medium' as const,
  summary: { ko: 'ap-northeast-2a의 추정 가격이 24시간과 7일 모두 가장 낮습니다.', en: 'ap-northeast-2a has the lowest estimated price at 24 hours and 7 days.' },
  rationale: {
    ko: '네 AZ 가운데 ap-northeast-2a의 추정 중앙값이 가장 낮고 범위도 좁습니다. 90일 이력에서 변동이 적었습니다. g6.xlarge의 placement score는 ap-northeast-2 리전 단위 값입니다.',
    en: 'Among the four AZs, ap-northeast-2a has the lowest estimated median and a narrow range. The price moved little over 90 days. The placement score of g6.xlarge is a value of the ap-northeast-2 Region.',
  },
};
const answer = (parsed: unknown, extra: object = {}) => ({ stop_reason: 'end_turn', parsed_output: parsed, usage: { input_tokens: 2100, output_tokens: 640 }, content: [], ...extra });

/** A client that records what it was asked and answers with `reply` (or throws it when it is an Error). */
function fakeClient(reply: unknown | (() => unknown)) {
  const calls: Array<{ body: any; options: any }> = [];
  return {
    calls,
    messages: {
      async parse(body: object, options?: object): Promise<unknown> {
        calls.push({ body, options });
        const r = typeof reply === 'function' ? (reply as () => unknown)() : reply;
        if (r instanceof Error) throw r;
        return r;
      },
    },
  };
}
const explain = (reply: unknown | (() => unknown)): Promise<ExplainResult> =>
  makeBedrockExplainer({ region: 'ap-northeast-2', effort: 'low', client: fakeClient(reply) }).explain(input);

describe('makeBedrockExplainer request', () => {
  it('asks Sonnet 5.6 for structured output with the configured effort and nothing the model rejects', async () => {
    const client = fakeClient(answer(good));
    const result = await makeBedrockExplainer({ region: 'ap-northeast-2', effort: 'medium', client }).explain(input);
    expect(result.ok).toBe(true);
    expect(client.calls).toHaveLength(1);
    const { body, options } = client.calls[0]!;
    expect(EXPLAIN_MODEL).toBe('global.anthropic.claude-sonnet-5-6');
    expect(body.model).toBe('global.anthropic.claude-sonnet-5-6');
    expect(body.max_tokens).toBe(4000);
    expect(body.output_config.effort).toBe('medium');
    expect(body.output_config.format.type).toBe('json_schema');
    expect(Object.keys(body.output_config.format.schema.properties).sort()).toEqual(['confidence', 'rationale', 'recommendedAz', 'summary']);
    for (const key of ['thinking', 'tool_choice', 'temperature', 'top_p', 'top_k', 'tools']) expect(body, key).not.toHaveProperty(key);
    expect(Object.keys(body).sort()).toEqual(['max_tokens', 'messages', 'model', 'output_config', 'system']);
    expect(options).toEqual({ timeout: 40_000, maxRetries: 0 });
  });
  it('sends the input as JSON in one user message and tells the model to call everything an estimate', async () => {
    const client = fakeClient(answer(good));
    await makeBedrockExplainer({ region: 'ap-northeast-2', effort: 'low', timeoutMs: 15_000, client }).explain(input);
    const { body, options } = client.calls[0]!;
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0].role).toBe('user');
    expect(body.messages[0].content).toContain(JSON.stringify(input));
    expect(body.system).toContain('추정');
    expect(body.system).toMatch(/estimate/);
    for (const word of ['보장', '확실', '반드시', '120', '400', '24시간', '7일', '90일']) expect(body.system, word).toContain(word);
    // the Korean words of the terms of the input, and the names that stay as they are
    for (const rule of ['Region is 리전', 'history is 이력', 'interruption is 중단 빈도', 'never 배치 점수, 확보 점수 or 온디맨드']) expect(body.system, rule).toContain(rule);
    expect(options.timeout).toBe(15_000);
  });
});

describe('makeBedrockExplainer answers', () => {
  it('returns the explanation and the token counts of the answer', async () => {
    expect(await explain(answer(good))).toEqual({ ok: true, value: good, usage: { input: 2100, output: 640 } });
  });
  it('records a refusal as a failure that was billed', async () => {
    expect(await explain(answer(null, { stop_reason: 'refusal' }))).toEqual({ ok: false, reason: 'refusal', billed: true });
    expect(await explain(answer(good, { stop_reason: 'refusal' }))).toEqual({ ok: false, reason: 'refusal', billed: true });
  });
  it('fails on an answer without parsed output, with a wrong shape, or cut off', async () => {
    expect(await explain(answer(null))).toEqual({ ok: false, reason: 'parse', billed: true });
    expect(await explain(answer({ ...good, confidence: 'sure' }))).toEqual({ ok: false, reason: 'parse', billed: true });
    expect(await explain(answer({ ...good, summary: { ko: 'x' } }))).toEqual({ ok: false, reason: 'parse', billed: true });
    expect(await explain(answer(good, { stop_reason: 'max_tokens' }))).toEqual({ ok: false, reason: 'parse', billed: true });
    // what the SDK throws when the text of an answer is not JSON of the schema
    const unparsed = () => { noteSent(); return new AnthropicBedrock.AnthropicError('Failed to parse structured output: x'); };
    expect(await explain(unparsed)).toEqual({ ok: false, reason: 'parse', billed: true });
    expect(await explain({ stop_reason: 'end_turn' })).toEqual({ ok: false, reason: 'parse', billed: true });
  });
  it('counts an answer that never matched the schema as billed, however it arrives', async () => {
    expect(await explain(answer(null, { stop_reason: 'schema_enforcement_failed' }))).toEqual({ ok: false, reason: 'parse', billed: true });
    // Bedrock reports it as an error status, after the model has written the answer
    const status400 = (message: string) => () => {
      noteSent();
      return AnthropicBedrock.APIError.generate(400, { message }, undefined, new Headers());
    };
    expect(await explain(status400('output_config.format: the response could not be completed to match the schema'))).toEqual({ ok: false, reason: 'parse', billed: true });
    // any other 400 is a request the model never saw
    expect(await explain(status400('max_tokens: must be greater than 0'))).toEqual({ ok: false, reason: 'api', billed: false });
  });
  it('fails on an AZ the input does not have', async () => {
    expect(await explain(answer({ ...good, recommendedAz: 'ap-northeast-2z' }))).toEqual({ ok: false, reason: 'az', billed: true });
  });
  it('fails on a summary over 120 characters and grounds over 400', async () => {
    const ko = (n: number): string => '추정'.repeat(n / 2);
    expect(await explain(answer({ ...good, summary: { ko: `${ko(120)}가`, en: good.summary.en } }))).toEqual({ ok: false, reason: 'length', billed: true });
    expect(await explain(answer({ ...good, rationale: { ko: good.rationale.ko, en: `${'estimate '.repeat(44)}abcde` } }))).toEqual({ ok: false, reason: 'length', billed: true });
    const edge = await explain(answer({ ...good, summary: { ko: ko(120), en: good.summary.en }, rationale: { ko: ko(400), en: good.rationale.en } }));
    expect(edge.ok).toBe(true);
  });
  it('fails on a word that promises an outcome', async () => {
    for (const ko of ['이 AZ가 가장 낮을 것이 확실합니다.', '확실히 낮습니다.', '낮은 가격이 보장됩니다.', '가격을 보장합니다.', '반드시 이 AZ를 선택해야 합니다.']) {
      expect(await explain(answer({ ...good, rationale: { ko, en: good.rationale.en } })), ko).toEqual({ ok: false, reason: 'wording', billed: true });
    }
    for (const en of ['This AZ is guaranteed to be the cheapest.', 'It guarantees a lower price.']) {
      expect(await explain(answer({ ...good, summary: { ko: good.summary.ko, en } })), en).toEqual({ ok: false, reason: 'wording', billed: true });
    }
  });
  it('passes a sentence that says the forecast is uncertain or promises nothing', () => {
    const ko = ['범위가 넓어 불확실성이 큽니다.', '이 예측은 불확실합니다.', '추정이며 확실하지 않습니다.', '확실치 않습니다.', '확실하다고 할 수 없습니다.', '가격을 보장하지 않습니다.', '보장되지 않는 추정입니다.', '보장할 수 없습니다.', '보장은 없습니다.', '불확실하지만 가격이 내려가지 않을 수 있습니다.'];
    const en = ['This is an estimate and not guaranteed.', 'There is no guarantee.', 'The forecast cannot guarantee it.', 'It cannot be guaranteed.', 'It does not guarantee a lower price.'];
    for (const text of ko) expect(checkExplanation(input, { ...good, rationale: { ko: text, en: good.rationale.en } }), text).toBeNull();
    for (const text of en) expect(checkExplanation(input, { ...good, rationale: { ko: good.rationale.ko, en: text } }), text).toBeNull();
  });
  it('still fails when a promise stands next to the caveat, or the caveat itself is denied', () => {
    const ko = [
      '불확실하지만 반드시 내려갑니다.', '확실하지 않지만 가격은 보장됩니다.', '불확실성이 없습니다.', '불확실하지 않습니다.',
      // a particle or an adverb between the word and its denial
      '불확실성이 전혀 없습니다.', '불확실성은 거의 없습니다.', '불확실하지는 않습니다.', '불확실하진 않습니다.', '불확실한 점은 없습니다.', '불확실성이 사라졌습니다.', '불확실하지만은 않습니다.',
    ];
    const en = ['It is not guaranteed today, but it is guaranteed to fall.', 'No guarantee is needed: the price guarantees it.'];
    for (const text of ko) expect(checkExplanation(input, { ...good, rationale: { ko: text, en: good.rationale.en } }), text).toBe('wording');
    for (const text of en) expect(checkExplanation(input, { ...good, rationale: { ko: good.rationale.ko, en: text } }), text).toBe('wording');
  });
  it('fails on an empty sentence', async () => {
    expect(await explain(answer({ ...good, summary: { ko: '  ', en: good.summary.en } }))).toEqual({ ok: false, reason: 'length', billed: true });
  });
  it('fails on a number in a sentence', async () => {
    expect(await explain(answer({ ...good, summary: { ko: '추정 가격은 0.0345달러입니다.', en: good.summary.en } }))).toEqual({ ok: false, reason: 'digits', billed: true });
    expect(await explain(answer({ ...good, rationale: { ko: good.rationale.ko, en: 'The estimated price falls by 12%.' } }))).toEqual({ ok: false, reason: 'digits', billed: true });
    expect(await explain(answer({ ...good, summary: { ko: good.summary.ko, en: 'Three of 4 AZs are close.' } }))).toEqual({ ok: false, reason: 'digits', billed: true });
  });
});

describe('checkExplanation', () => {
  it('lets AZ names, the type, the Region and the three periods through', () => {
    expect(checkExplanation(input, good)).toBeNull();
    const periods = {
      ...good,
      summary: { ko: 'ap-northeast-2a가 24시간, 7일, 90일 모두 낮게 추정됩니다.', en: 'ap-northeast-2a is estimated lowest over 24 hours, 7 days and 90 days.' },
      rationale: { ko: '24시간 뒤와 7일 뒤 추정입니다.', en: 'A 24-hour and a 7-day estimate from 90-day history of g6.xlarge with an L4 GPU.' },
    };
    expect(checkExplanation(input, periods)).toBeNull();
  });
  it('names what is wrong', () => {
    expect(checkExplanation(input, { ...good, recommendedAz: 'us-east-1a' })).toBe('az');
    expect(checkExplanation(input, { ...good, summary: { ko: '추정 가격은 0.0345입니다.', en: good.summary.en } })).toBe('digits');
    expect(checkExplanation(input, { ...good, summary: { ko: good.summary.ko, en: 'x'.repeat(121) } })).toBe('length');
    expect(checkExplanation(input, { ...good, summary: { ko: '24시간 뒤 12시간 추정', en: good.summary.en } })).toBe('digits');
  });
  // "Write no numbers" stands. What passes is a name with a digit, and the periods and levels the prompt or the input itself names.
  const withKo = (ko: string) => ({ ...good, rationale: { ko, en: good.rationale.en } });
  const withEn = (en: string) => ({ ...good, rationale: { ko: good.rationale.ko, en } });
  it.each([
    'EC2 Spot 가격의 추정입니다.',
    '최근 30일 동안 가격 변동이 적었습니다.',
    '이력이 14일 미만이라 참고용 추정입니다.',
    '최근 1주일 동안 가격이 거의 같았습니다.',
    '최근 1개월의 중단 빈도는 낮은 편입니다.',
    '범위 안에 든 비율이 기대 수준인 80%에 가깝습니다.',
    'placement score는 1에서 10 사이의 값이며 높은 편으로 추정됩니다.',
    '리전의 중단 빈도는 5-10% 구간입니다.',
    '리전의 중단 빈도는 5%에서 10% 사이입니다.',
  ])('lets a Korean sentence through: %s', (ko) => {
    expect(checkExplanation(input, withKo(ko))).toBeNull();
  });
  it.each([
    'An estimate for Amazon EC2 Spot Instances.',
    'The price moved little over the last 30 days.',
    'A 30-day change that is small.',
    'Less than 14 days of history, so the estimate is a reference.',
    'The price stayed about the same over the last 1 week.',
    'Interruptions over the last 1 month were few.',
    'The share inside the range is near the expected 80%.',
    'The placement score, on a scale of 1 to 10, is estimated to stay high.',
    'The interruption range of the Region is 5-10%.',
  ])('lets an English sentence through: %s', (en) => {
    expect(checkExplanation(input, withEn(en))).toBeNull();
  });
  it.each([
    '최근 20일 동안 가격 변동이 적었습니다.',
    '최근 2주일 동안 가격이 거의 같았습니다.',
    '최근 3개월의 추정입니다.',
    '범위 안에 든 비율이 79%입니다.',
    '범위 안에 든 비율이 0.8에 가깝습니다.',
    'placement score는 10점으로 추정됩니다.',
    '추정 가격은 1달러보다 낮습니다.',
    '리전의 중단 빈도는 15% 구간입니다.',
    '4개 AZ의 추정 가격이 비슷합니다.',
    'EC22 가격의 추정입니다.',
  ])('still refuses a Korean sentence with a free number: %s', (ko) => {
    expect(checkExplanation(input, withKo(ko))).toBe('digits');
  });
  it.each([
    'The price moved little over the last 45 days.',
    'The price stayed about the same over 2 weeks.',
    'The share inside the range is 79%.',
    'The share inside the range is near 0.8.',
    'The placement score is estimated at 10.',
    'The interruption range of the Region is above 20%.',
    'The estimated price is under 1 USD.',
  ])('still refuses an English sentence with a free number: %s', (en) => {
    expect(checkExplanation(input, withEn(en))).toBe('digits');
  });
  it('lets no interruption level through when the input has none', () => {
    const none = { ...input, interruption: null };
    expect(checkExplanation(none, withKo('리전의 중단 빈도는 5-10% 구간입니다.'))).toBe('digits');
  });
  it('accepts what the schema describes', () => {
    expect(ExplanationSchema.safeParse(good).success).toBe(true);
    expect(ExplanationSchema.safeParse({ ...good, confidence: 'certain' }).success).toBe(false);
  });
});

describe('makeBedrockExplainer errors', () => {
  const E = AnthropicBedrock;
  it('counts a timeout as billed', async () => {
    expect(await explain(new E.APIConnectionTimeoutError({ message: 'Request timed out.' }))).toEqual({ ok: false, reason: 'timeout', billed: true });
  });
  it('stops waiting for an answer that does not end', async () => {
    const client = { messages: { parse: () => new Promise<unknown>(() => {}) } };
    const started = Date.now();
    expect(await makeBedrockExplainer({ region: 'r', effort: 'low', timeoutMs: 30, client }).explain(input)).toEqual({ ok: false, reason: 'timeout', billed: true });
    expect(Date.now() - started).toBeLessThan(2_000);
  });
  it('does not count an SDK error raised before the request left', async () => {
    expect(await explain(new E.AnthropicError('Streaming is required'))).toEqual({ ok: false, reason: 'api', billed: false });
  });
  it('does not count an error before the request left, such as credentials that could not be resolved', async () => {
    expect(await explain(new E.APIConnectionError({ message: 'Failed to resolve AWS credentials from the credential provider chain.' }))).toEqual({ ok: false, reason: 'api', billed: false });
    expect(await explain(new Error('boom'))).toEqual({ ok: false, reason: 'api', billed: false });
  });
  it('counts a connection that failed after the request left', async () => {
    const reply = () => { noteSent(); return new E.APIConnectionError({ message: 'Connection error.' }); };
    expect(await explain(reply)).toEqual({ ok: false, reason: 'api', billed: true });
  });
  it('does not count an error status, which is not billed', async () => {
    const reply = () => { noteSent(); return E.APIError.generate(429, { error: { type: 'rate_limit_error', message: 'slow down' } }, 'slow down', new Headers()); };
    expect(await explain(reply)).toEqual({ ok: false, reason: 'api', billed: false });
    const denied = () => { noteSent(); return E.APIError.generate(403, { error: { type: 'permission_error', message: 'no' } }, 'no', new Headers()); };
    expect(await explain(denied)).toEqual({ ok: false, reason: 'api', billed: false });
  });
  it('keeps the calls of two requests apart', async () => {
    const sent = makeBedrockExplainer({ region: 'r', effort: 'low', client: fakeClient(() => { noteSent(); return new E.APIConnectionError({ message: 'x' }); }) });
    const unsent = makeBedrockExplainer({ region: 'r', effort: 'low', client: fakeClient(() => new E.APIConnectionError({ message: 'x' })) });
    const [a, b] = await Promise.all([sent.explain(input), unsent.explain(input)]);
    expect([a, b]).toEqual([{ ok: false, reason: 'api', billed: true }, { ok: false, reason: 'api', billed: false }]);
  });
});

describe('fixedExplainer', () => {
  it('recommends the AZ with the lowest 24-hour median in fixed sentences that pass the checks', async () => {
    const result = await fixedExplainer().explain(input);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.recommendedAz).toBe('ap-northeast-2a');
    expect(result.usage).toEqual({ input: 0, output: 0 });
    expect(checkExplanation(input, result.value)).toBeNull();
    expect(result.value.summary.ko).toContain('추정');
    expect(JSON.stringify(result.value)).not.toMatch(/보장|확실|반드시/);
  });
  it('fails without an AZ to recommend', async () => {
    expect(await fixedExplainer().explain({ ...input, azs: [] })).toEqual({ ok: false, reason: 'az', billed: false });
  });
});

describe('effortOf', () => {
  it('reads the three levels and falls back to the measured choice when nothing is set', () => {
    expect(DEFAULT_EFFORT).toBe('medium');
    expect(effortOf(undefined)).toBe('medium');
    expect(effortOf('')).toBe('medium');
    expect(['low', 'medium', 'high'].map((e) => effortOf(e))).toEqual(['low', 'medium', 'high']);
  });
  it('refuses any other value', () => {
    expect(() => effortOf('max')).toThrow(/FORECAST_EFFORT/);
    expect(() => effortOf('Low')).toThrow(/FORECAST_EFFORT/);
  });
});
