import type Anthropic from '@anthropic-ai/sdk';
import type { ChatModel, ModelParams, ModelStream } from './model.js';

// A model that answers from a script, for the tests and for the app the browser tests run
// against. It never leaves the process. The configuration refuses to turn it on in production.

/** What one call answers. */
export interface FakeStep {
  /** the message begins with a thinking block, as a call with thinking does */
  thinking?: boolean;
  /** the answer text, in the pieces it arrives in */
  text?: string[];
  tools?: Array<{ name: string; input: unknown }>;
  /** the stop reason; without one it is `tool_use` when the step has tools and `end_turn` otherwise */
  stop?: Anthropic.Message['stop_reason'];
  /** the call fails with this HTTP status after its text */
  fail?: { status: number };
  /** milliseconds before the first text */
  delayMs?: number;
}

export interface FakeModel extends ChatModel {
  /** what each call was given, copied when it was made, and its signal */
  calls: Array<{ params: ModelParams; signal: AbortSignal }>;
}

const HANGUL = /[가-힣]/;
const PRICE = /price|가격/i;

type Block = { type: string; [key: string]: unknown };
const blocksOf = (message: Anthropic.MessageParam | undefined): Block[] => (Array.isArray(message?.content) ? (message.content as unknown as Block[]) : []);

/** The newest question of the conversation: the last message of the user that is text. */
function questionOf(params: ModelParams): string {
  for (let i = params.messages.length - 1; i >= 0; i--) {
    const message = params.messages[i];
    if (message?.role === 'user' && typeof message.content === 'string') return message.content;
  }
  return '';
}

function plain(korean: boolean): string[] {
  return korean ? ['시험용 모델의 ', '답입니다.'] : ['This is the answer ', 'of the test model.'];
}

/** The answer after a search: the first row of its result, or that there is none. */
function fromResult(content: unknown, korean: boolean): string[] {
  let row: { type?: unknown; region?: unknown; spot?: unknown } | undefined;
  try {
    const parsed = JSON.parse(String(content)) as { rows?: unknown };
    if (Array.isArray(parsed.rows)) row = parsed.rows[0] as typeof row;
  } catch {
    row = undefined;
  }
  if (!row || typeof row.type !== 'string') return korean ? ['조건에 맞는 타입을 ', '찾지 못했습니다.'] : ['No instance type ', 'matched the search.'];
  const { type, region, spot } = row;
  return korean
    ? ['가장 낮은 Spot 가격은 ', `${type}의 `, `시간당 ${String(spot)} USD입니다. `, `리전은 ${String(region)}입니다.`]
    : ['The lowest Spot price is ', `${type} at `, `${String(spot)} USD per hour `, `in ${String(region)}.`];
}

/** The script of a model without steps: a question about prices is searched and answered from the result, any other is answered at once. */
function scripted(params: ModelParams): FakeStep {
  const korean = HANGUL.test(questionOf(params));
  const last = params.messages[params.messages.length - 1];
  const result = blocksOf(last).find((block) => block.type === 'tool_result');
  if (result) return { text: fromResult(result['content'], korean) };
  if (typeof last?.content === 'string' && PRICE.test(last.content)) {
    // like the measured model with thinking turned off, it says a few words before the call
    return { text: [korean ? '가격을 확인하겠습니다. ' : 'Let me look at the prices. '], tools: [{ name: 'search_instances', input: { sort: 'price', limit: 3 } }] };
  }
  return { text: plain(korean) };
}

function abortError(): Error {
  return Object.assign(new Error('the call was aborted'), { name: 'AbortError' });
}

/** Waits, and stops waiting with an AbortError when the signal is aborted. Leaves no timer behind. */
function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(abortError());
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * A model that plays `steps`, one per call, and answers plainly once they are used up. Without
 * steps it picks a script by the words of the question: `price` or `가격` searches and answers
 * from the result, anything else is answered without a tool. A call that may not use tools
 * answers with text, as the API does.
 */
export function fakeModel(steps?: FakeStep[]): FakeModel {
  const calls: FakeModel['calls'] = [];
  return {
    calls,
    stream(params, { signal }): ModelStream {
      calls.push({ params: structuredClone(params), signal });
      const number = calls.length;
      const korean = HANGUL.test(questionOf(params));
      const step = steps ? (steps[number - 1] ?? { text: plain(korean) }) : scripted(params);
      const tools = params.toolChoice === 'none' ? [] : (step.tools ?? []);
      const text = params.toolChoice === 'none' && (step.text ?? []).length === 0 && (step.tools ?? []).length > 0 ? plain(korean) : (step.text ?? []);
      const failure = step.fail ? Object.assign(new Error('the fake model failed'), { status: step.fail.status }) : null;

      const joined = text.join('');
      const content: Block[] = [
        ...(step.thinking ? [{ type: 'thinking', thinking: '', signature: `fake-signature-${number}` }] : []),
        ...(joined === '' ? [] : [{ type: 'text', text: joined }]),
        ...tools.map((tool, i) => ({ type: 'tool_use', id: `toolu_fake_${number}_${i + 1}`, name: tool.name, input: tool.input })),
      ];
      const message = {
        id: `msg_fake_${number}`,
        type: 'message',
        role: 'assistant',
        model: 'fake',
        content,
        stop_reason: step.stop ?? (tools.length > 0 ? 'tool_use' : 'end_turn'),
        stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0 },
      } as unknown as Anthropic.Message;

      return {
        text: (async function* () {
          if (step.delayMs) await wait(step.delayMs, signal);
          for (const piece of text) {
            if (signal.aborted) throw abortError();
            yield piece;
          }
          if (failure) throw failure;
        })(),
        final: () => (failure ? Promise.reject(failure) : Promise.resolve(message)),
      };
    },
  };
}
