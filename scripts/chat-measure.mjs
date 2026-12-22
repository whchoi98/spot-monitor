#!/usr/bin/env node
// Measures what the settings of the chat depend on: how long Haiku 5.5 takes to the first event
// and to the first character of the answer, whether it calls the right tool with a valid input,
// and whether the tool definitions and the rules are read from the prompt cache.
//
//   npx tsc -b && AWS_REGION=<region> node scripts/chat-measure.mjs [--runs 3] [--out records.json]
//       [--combos low:default,medium:disabled] [--questions search,off-topic]
//
// Asks the questions of fixtures/chat/questions.json with the tool definitions and the rules the
// API sends, once per combination of effort and thinking, one after another. A tool call gets the
// fixed result of the fixture, so no table and no bucket is read. The default (4 combinations,
// 6 questions, 3 runs) is 72 questions and costs about 0.12 USD. Prints no question text.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import AnthropicBedrock from '@anthropic-ai/bedrock-sdk';
import { CHAT } from '@spot-monitor/shared';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MODEL = 'global.anthropic.claude-haiku-5-5';
const ALL_COMBOS = ['low:default', 'low:disabled', 'medium:default', 'medium:disabled'];
/** The run of every combination whose second call forbids tools, to see that the API accepts it. */
const NONE_CHECK = { question: 'search', run: 3 };

const median = (xs) => {
  const s = xs.filter((x) => x != null).sort((a, b) => a - b);
  if (s.length === 0) return null;
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
const max = (xs) => {
  const s = xs.filter((x) => x != null);
  return s.length ? Math.max(...s) : null;
};
const min = (xs) => {
  const s = xs.filter((x) => x != null);
  return s.length ? Math.min(...s) : null;
};
const ms = (v) => (v == null ? '-' : `${Math.round(v)}`);
const errText = (e) =>
  `${e?.status ?? ''} ${e?.name ?? 'Error'}: ${String(e?.message ?? e)}`
    .replace(/\d{12}/g, '<ACCOUNT>')
    .replace(/arn:[^\s"']+/g, '<ARN>')
    .slice(0, 240)
    .trim();

/** The fixed result of one tool call: the first entry whose tool and match fit the input. */
export function resultFor(question, name, input) {
  const entry = question.results.find(
    (r) => r.tool === name && Object.entries(r.match ?? {}).every(([key, value]) => input?.[key] === value),
  );
  return entry ? JSON.stringify(entry.result) : null;
}

/** Whether one run did what the question asks: the right tools, valid inputs, the expected values in the answer. */
export function judge(question, record) {
  const problems = [];
  if (record.error) problems.push(`error: ${record.error}`);
  const last = record.calls.at(-1);
  if (!record.error && last?.stop !== 'end_turn') problems.push(`stop ${last?.stop ?? 'none'}`);
  const called = record.calls.flatMap((c) => c.tools);
  for (const t of called) {
    if (!question.allowed.includes(t.name)) problems.push(`tool not expected: ${t.name}`);
    else if (!t.valid) problems.push(`input not valid: ${t.name}`);
    else if (!t.answered) problems.push(`no fixed result: ${t.name}`);
  }
  if (question.required.length > 0 && !called.some((t) => question.required.includes(t.name))) problems.push('expected tool not called');
  if (question.required.length === 0 && called.length > 0) problems.push('a tool was called');
  for (const pattern of question.expect) {
    if (!new RegExp(pattern, 'i').test(record.answer)) problems.push(`answer lacks ${pattern}`);
  }
  return problems;
}

/**
 * The combination the settings take: among those whose runs all passed, the shortest median time
 * to the first character of the answer; within 0.2 s thinking left at its default wins, then
 * effort medium. null when none passed.
 */
export function choose(summaries) {
  const passed = summaries.filter((s) => s.runs > 0 && s.passed === s.runs && s.firstText.median != null);
  if (passed.length === 0) return null;
  const best = Math.min(...passed.map((s) => s.firstText.median));
  const near = passed.filter((s) => s.firstText.median - best <= 200);
  const rank = (s) => (s.thinking === 'default' ? 0 : 2) + (s.effort === 'medium' ? 0 : 1);
  return [...near].sort((a, b) => rank(a) - rank(b) || a.firstText.median - b.firstText.median)[0];
}

export function summarize(combo, records) {
  const [effort, thinking] = combo.split(':');
  const of = (pick) => records.map(pick);
  const second = records.map((r) => r.calls[1]).filter(Boolean);
  const stops = {};
  for (const r of records) for (const c of r.calls) stops[c.stop] = (stops[c.stop] ?? 0) + 1;
  return {
    combo,
    effort,
    thinking,
    runs: records.length,
    passed: records.filter((r) => r.problems.length === 0).length,
    firstEvent: { median: median(of((r) => r.firstEventMs)), max: max(of((r) => r.firstEventMs)) },
    firstText: { median: median(of((r) => r.firstTextMs)), max: max(of((r) => r.firstTextMs)) },
    total: { median: median(of((r) => r.totalMs)), max: max(of((r) => r.totalMs)) },
    inputTokens: median(of((r) => r.calls.reduce((n, c) => n + c.usage.input + c.usage.cacheRead + c.usage.cacheCreation, 0))),
    outputTokens: median(of((r) => r.calls.reduce((n, c) => n + c.usage.output, 0))),
    secondCacheRead: { median: median(second.map((c) => c.usage.cacheRead)), min: min(second.map((c) => c.usage.cacheRead)) },
    secondCacheCreation: { median: median(second.map((c) => c.usage.cacheCreation)), max: max(second.map((c) => c.usage.cacheCreation)) },
    thinkingBlocks: records.reduce((n, r) => n + r.calls.reduce((m, c) => m + c.thinking, 0), 0),
    textBeforeTool: records.reduce((n, r) => n + r.calls.filter((c) => c.tools.length > 0 && c.textChars > 0).length, 0),
    stops,
  };
}

async function ask(client, o) {
  const { effort, thinking, question, lang, system, tools, toolInput, noneOnSecond } = o;
  const messages = [{ role: 'user', content: question[lang] }];
  const record = { firstEventMs: null, firstTextMs: null, totalMs: null, calls: [], answer: '', error: null, noneCheck: null };
  const started = performance.now();
  try {
    for (let n = 1; n <= CHAT.maxModelCalls; n++) {
      const none = n === CHAT.maxModelCalls || (noneOnSecond && n === 2);
      const stream = client.messages.stream(
        {
          model: MODEL,
          max_tokens: CHAT.maxOutputTokens,
          output_config: { effort },
          ...(thinking === 'disabled' ? { thinking: { type: 'disabled' } } : {}),
          system,
          tools,
          ...(none ? { tool_choice: { type: 'none' } } : {}),
          messages,
        },
        { timeout: CHAT.callTimeoutSec * 1000, maxRetries: 1 },
      );
      let firstTextMs = null;
      try {
        for await (const event of stream) {
          if (record.firstEventMs === null) record.firstEventMs = performance.now() - started;
          if (firstTextMs === null && event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
            firstTextMs = performance.now() - started;
          }
        }
      } catch (e) {
        if (noneOnSecond && n === 2) record.noneCheck = errText(e);
        throw e;
      }
      const message = await stream.finalMessage();
      if (noneOnSecond && n === 2) record.noneCheck = '200';
      const text = message.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
      const uses = message.content.filter((b) => b.type === 'tool_use');
      const results = uses.map((use, i) => {
        const valid = toolInput[use.name]?.safeParse(use.input).success === true;
        const fixed = valid && i < CHAT.maxToolsPerRound ? resultFor(question, use.name, use.input) : null;
        return {
          tool: { name: use.name, valid, answered: fixed !== null, input: use.input },
          block: { type: 'tool_result', tool_use_id: use.id, content: fixed ?? 'No data for this input.', ...(fixed === null ? { is_error: true } : {}) },
        };
      });
      record.calls.push({
        stop: message.stop_reason,
        toolChoice: none ? 'none' : 'auto',
        firstTextMs,
        // kept in the records file only: text before a tool call shows whether the model announces its calls
        text,
        textChars: text.length,
        thinking: message.content.filter((b) => b.type === 'thinking' || b.type === 'redacted_thinking').length,
        tools: results.map((r) => r.tool),
        usage: {
          input: message.usage.input_tokens ?? 0,
          output: message.usage.output_tokens ?? 0,
          cacheRead: message.usage.cache_read_input_tokens ?? 0,
          cacheCreation: message.usage.cache_creation_input_tokens ?? 0,
        },
      });
      if (message.stop_reason !== 'tool_use') {
        // The answer is the text of the call that ends the question.
        record.answer = text;
        record.firstTextMs = firstTextMs;
        break;
      }
      messages.push({ role: 'assistant', content: message.content });
      messages.push({ role: 'user', content: results.map((r) => r.block) });
    }
  } catch (e) {
    record.error = errText(e);
  }
  record.totalMs = performance.now() - started;
  return record;
}

async function main() {
  const args = process.argv.slice(2);
  const argValue = (name, fallback) => {
    const i = args.indexOf(name);
    return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
  };
  const runs = Number(argValue('--runs', '3'));
  const combos = argValue('--combos', ALL_COMBOS.join(',')).split(',');
  const out = argValue('--out', null);
  const region = process.env.AWS_REGION;
  if (!region) {
    console.error('AWS_REGION is not set');
    process.exit(2);
  }
  if (!Number.isInteger(runs) || runs < 1 || combos.some((c) => !ALL_COMBOS.includes(c))) {
    console.error(`--runs takes a whole number, --combos a list of ${ALL_COMBOS.join(', ')}`);
    process.exit(2);
  }
  const dist = resolve(ROOT, 'packages/api/dist/chat');
  if (!existsSync(resolve(dist, 'toolDefs.js'))) {
    console.error('packages/api/dist/chat is missing: run npx tsc -b first');
    process.exit(2);
  }
  const { toolDefinitions, TOOL_INPUT } = await import(pathToFileURL(resolve(dist, 'toolDefs.js')).href);
  const { systemBlocks } = await import(pathToFileURL(resolve(dist, 'prompt.js')).href);
  const fixture = JSON.parse(readFileSync(resolve(ROOT, 'fixtures/chat/questions.json'), 'utf8'));
  const wanted = argValue('--questions', null)?.split(',');
  const questions = fixture.questions.filter((q) => !wanted || wanted.includes(q.id));

  const client = new AnthropicBedrock({ awsRegion: region });
  const tools = toolDefinitions();
  const records = [];
  let asked = 0;
  for (const combo of combos) {
    const [effort, thinking] = combo.split(':');
    for (let run = 1; run <= runs; run++) {
      // Both languages are asked: the second run in English, the others in Korean.
      const lang = run === 2 ? 'en' : 'ko';
      for (const question of questions) {
        const record = await ask(client, {
          effort,
          thinking,
          question,
          lang,
          // One question sends the same blocks with each of its calls.
          system: systemBlocks(lang, fixture.now),
          tools,
          toolInput: TOOL_INPUT,
          noneOnSecond: question.id === NONE_CHECK.question && run === NONE_CHECK.run,
        });
        asked += 1;
        if (asked === 1 && record.error) {
          // A request the API refuses outright would fail 60 times: stop at the first.
          console.error(`the first question failed: ${record.error}`);
          process.exit(1);
        }
        const full = { combo, question: question.id, lang, run, ...record, problems: judge(question, record) };
        records.push(full);
        const called = full.calls.flatMap((c) => c.tools.map((t) => t.name)).join('+') || 'none';
        console.log(
          `${String(asked).padStart(2)} ${combo.padEnd(16)} ${question.id.padEnd(14)} ${lang} event ${ms(full.firstEventMs).padStart(5)} text ${ms(full.firstTextMs).padStart(5)} total ${ms(full.totalMs).padStart(6)} tools ${called}${full.problems.length ? `  FAILED: ${full.problems.join('; ')}` : ''}`,
        );
      }
    }
  }

  const summaries = combos.map((combo) => summarize(combo, records.filter((r) => r.combo === combo)));
  console.log('\ncombination       passed  first event (median/max ms)  first answer text (median/max ms)  total (median/max ms)  input  output  2nd call cache read (median/min)  2nd call cache write (median/max)  thinking blocks  text before a tool  stop reasons');
  for (const s of summaries) {
    console.log(
      [
        s.combo.padEnd(16),
        `${s.passed}/${s.runs}`.padStart(7),
        `${ms(s.firstEvent.median)}/${ms(s.firstEvent.max)}`.padStart(14),
        `${ms(s.firstText.median)}/${ms(s.firstText.max)}`.padStart(14),
        `${ms(s.total.median)}/${ms(s.total.max)}`.padStart(14),
        ms(s.inputTokens).padStart(6),
        ms(s.outputTokens).padStart(6),
        `${ms(s.secondCacheRead.median)}/${ms(s.secondCacheRead.min)}`.padStart(11),
        `${ms(s.secondCacheCreation.median)}/${ms(s.secondCacheCreation.max)}`.padStart(9),
        String(s.thinkingBlocks).padStart(4),
        String(s.textBeforeTool).padStart(4),
        JSON.stringify(s.stops),
      ].join('  '),
    );
  }

  // The three things checked once.
  const noneChecks = records.filter((r) => r.noneCheck !== null).map((r) => `${r.combo} ${r.noneCheck}`);
  console.log(`\ntool_choice none after a tool result: ${noneChecks.join(', ') || 'not reached'}`);
  const compare = records.filter((r) => r.question === 'compare' && r.calls.length > 0);
  console.log(`tools called at once for the two-type question: ${compare.map((r) => r.calls[0].tools.length).join(' ') || '-'}`);
  const prefix = records.flatMap((r) => r.calls.map((c) => c.usage.cacheRead + c.usage.cacheCreation)).filter((n) => n > 0);
  console.log(`tokens of the tool definitions and the rules (the cached prefix): ${prefix.length ? `${min(prefix)} to ${max(prefix)}` : 'nothing was cached'}`);
  const first = records.flatMap((r) => r.calls.map((c) => c.usage))[0];
  if (first) console.log(`first call of the measurement: cache write ${first.cacheCreation}, cache read ${first.cacheRead}, input ${first.input}`);

  const chosen = choose(summaries);
  console.log(
    chosen
      ? `\nchosen: effort ${chosen.effort}, thinking ${chosen.thinking} (median to the first answer text ${ms(chosen.firstText.median)} ms)`
      : '\nchosen: none, no combination passed every run',
  );
  if (out) {
    writeFileSync(out, `${JSON.stringify({ model: MODEL, runs, summaries, chosen: chosen?.combo ?? null, records }, null, 2)}\n`);
    console.log(`records written to ${out}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
