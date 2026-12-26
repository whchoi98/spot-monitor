#!/usr/bin/env node
// Checks that both models answer from this environment and measures what the chatbot and the
// forecast depend on: streaming with one tool call (Haiku 5.5) and structured output (Sonnet 5.6).
//
//   AWS_REGION=<region> node scripts/bedrock-check.mjs [--runs 3] [--clients runtime,mantle]   (default: runtime)
//
// Prints one table per call type and exits 1 when any row failed. Costs well under 1 USD.
import AnthropicBedrock, { AnthropicBedrockMantle } from '@anthropic-ai/bedrock-sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';

const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const runs = Number(argValue('--runs', '3'));
const wanted = argValue('--clients', 'runtime').split(',');
const region = process.env.AWS_REGION;
if (!region) {
  console.error('AWS_REGION is not set');
  process.exit(2);
}

// The same two models behind each endpoint. bedrock-runtime takes the global inference profile
// ID, bedrock-mantle takes the provider-prefixed ID and routes through its global endpoint.
const CLIENTS = {
  runtime: {
    make: () => new AnthropicBedrock({ awsRegion: region }),
    haiku: 'global.anthropic.claude-haiku-5-5',
    sonnet: 'global.anthropic.claude-sonnet-5-6',
  },
  mantle: {
    make: () => new AnthropicBedrockMantle({ awsRegion: region }),
    haiku: 'anthropic.claude-haiku-5-5',
    // Sonnet 5.6 is served by bedrock-runtime only
    sonnet: null,
  },
};

const GET_TIME = {
  name: 'get_time',
  description: 'Returns the current time in UTC as an ISO 8601 string.',
  input_schema: { type: 'object', properties: {}, additionalProperties: false },
};

const median = (xs) => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
const ms = (v) => (v == null ? '-' : `${Math.round(v)} ms`);
const errText = (e) => `${e?.status ?? ''} ${e?.name ?? 'Error'}: ${String(e?.message ?? e).slice(0, 160)}`.trim();

// One chatbot-shaped turn: a streamed request that calls the tool, then a second streamed request
// with the tool result. Times are measured from the start of the first request.
async function haikuTurn(client, model, effort) {
  const started = performance.now();
  let firstEventMs = null;
  let firstTextMs = null;
  let toolCalled = false;
  const messages = [
    { role: 'user', content: 'What time is it now in UTC? Call get_time, then answer in one short sentence.' },
  ];
  for (let step = 0; step < 3; step++) {
    const stream = client.messages.stream({
      model,
      max_tokens: 1024,
      output_config: { effort },
      tools: [GET_TIME],
      messages,
    });
    for await (const event of stream) {
      if (firstEventMs === null) firstEventMs = performance.now() - started;
      if (toolCalled && firstTextMs === null && event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
        firstTextMs = performance.now() - started;
      }
    }
    const message = await stream.finalMessage();
    if (message.stop_reason === 'refusal') throw new Error('refusal');
    const toolUses = message.content.filter((b) => b.type === 'tool_use');
    if (message.stop_reason !== 'tool_use' || toolUses.length === 0) break;
    toolCalled = true;
    messages.push({ role: 'assistant', content: message.content });
    messages.push({
      role: 'user',
      content: toolUses.map((b) => ({ type: 'tool_result', tool_use_id: b.id, content: new Date().toISOString() })),
    });
  }
  return { firstEventMs, firstTextMs, toolCalled, totalMs: performance.now() - started };
}

const Range = z.object({ low: z.number(), mid: z.number(), high: z.number() });

// One forecast-shaped call: default thinking, no tool_choice, structured output.
async function sonnetCall(client, model) {
  const started = performance.now();
  const response = await client.messages.parse({
    model,
    max_tokens: 4000,
    messages: [
      {
        role: 'user',
        content:
          'Hourly Spot prices in USD for one instance type, oldest first: 0.412, 0.415, 0.409, 0.418, 0.421. ' +
          'Give a plausible range for the price 24 hours from now as low, mid and high.',
      },
    ],
    output_config: { format: zodOutputFormat(Range) },
  });
  const out = response.parsed_output;
  const valid = Range.safeParse(out).success && out.low <= out.mid && out.mid <= out.high;
  return {
    totalMs: performance.now() - started,
    valid,
    stop: response.stop_reason,
    inputTokens: response.usage.input_tokens,
    outputTokens: response.usage.output_tokens,
  };
}

let failed = 0;
const haikuRows = [];
const sonnetRows = [];

for (const name of wanted) {
  const spec = CLIENTS[name];
  if (!spec) {
    console.error(`unknown client: ${name}`);
    process.exit(2);
  }
  const client = spec.make();

  for (const effort of ['low', 'medium']) {
    const ok = [];
    const errors = [];
    for (let i = 0; i < runs; i++) {
      try {
        ok.push(await haikuTurn(client, spec.haiku, effort));
      } catch (e) {
        errors.push(errText(e));
      }
    }
    const toolRuns = ok.filter((r) => r.toolCalled).length;
    if (errors.length > 0 || toolRuns < ok.length) failed++;
    haikuRows.push({
      client: name,
      model: spec.haiku,
      effort,
      ok: `${ok.length}/${runs}`,
      toolCalled: `${toolRuns}/${ok.length}`,
      firstEvent: ms(median(ok.map((r) => r.firstEventMs))),
      firstText: ms(median(ok.filter((r) => r.firstTextMs != null).map((r) => r.firstTextMs))),
      total: ms(median(ok.map((r) => r.totalMs))),
      error: errors[0] ?? '',
    });
  }

  if (spec.sonnet) {
    const ok = [];
    const errors = [];
    for (let i = 0; i < runs; i++) {
      try {
        ok.push(await sonnetCall(client, spec.sonnet));
      } catch (e) {
        errors.push(errText(e));
      }
    }
    const validRuns = ok.filter((r) => r.valid).length;
    if (errors.length > 0 || validRuns < ok.length) failed++;
    sonnetRows.push({
      client: name,
      model: spec.sonnet,
      ok: `${ok.length}/${runs}`,
      schemaValid: `${validRuns}/${ok.length}`,
      total: ms(median(ok.map((r) => r.totalMs))),
      inputTokens: median(ok.map((r) => r.inputTokens)) ?? '-',
      outputTokens: median(ok.map((r) => r.outputTokens)) ?? '-',
      error: errors[0] ?? '',
    });
  }
}

console.log(`region ${region}, ${runs} runs per row, medians`);
console.log('\nHaiku 5.5: streaming, one tool call (get_time), time to first answer text');
console.table(haikuRows);
console.log('\nSonnet 5.6: structured output {low, mid, high}, default thinking');
console.table(sonnetRows);
if (failed > 0) {
  console.error(`${failed} row(s) failed`);
  process.exit(1);
}
