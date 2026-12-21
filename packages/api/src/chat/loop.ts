import type Anthropic from '@anthropic-ai/sdk';
import { CHAT, TOOL_NAMES, type ChatEvent, type ChatRequest, type ToolName } from '@spot-monitor/shared';
import type { ChatModel } from './model.js';
import { systemBlocks } from './prompt.js';
import type { ToolData } from './toolData.js';
import { toolDefinitions } from './toolDefs.js';
import { runTool, type ToolOutcome } from './tools.js';

// One question: up to three model calls with the tools of the chat between them. The loop is
// written by hand instead of with the SDK's tool runner, because it streams the text to the
// visitor while it arrives, counts its calls and has to stop the moment the visitor leaves.

export interface ChatResult {
  /** model calls that were begun */
  calls: number;
  /**
   * Why the question ended with the error `model`, for the log: `api:` with the name of the error
   * and its HTTP status, or `stop:` with the stop reason. Never a text of the question or the answer.
   */
  failure?: string;
}

const ABORTED = Symbol('aborted');

/** The value of `work`, or ABORTED as soon as the signal is aborted. A failure of `work` after that is dropped, not left unhandled. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T | typeof ABORTED> {
  return new Promise((resolve, reject) => {
    const onAbort = (): void => resolve(ABORTED);
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

const isToolName = (name: string): name is ToolName => (TOOL_NAMES as readonly string[]).includes(name);
const word = (text: string): string => text.replace(/[^\w.-]/g, '').slice(0, 40);

/** A thrown error as a word for the log: the class the SDK gave it and its HTTP status, nothing of its message. */
function failureOf(err: unknown): string {
  if (!(err instanceof Error)) return 'api:unknown';
  const name = [err.constructor.name, err.name].find((n) => typeof n === 'string' && n !== '' && n !== 'Error') ?? 'Error';
  const status = (err as { status?: unknown }).status;
  return `api:${word(name)}${typeof status === 'number' ? `:${status}` : ''}`;
}

const TOO_MANY = JSON.stringify({
  error: 'too-many-tools',
  message: `Only ${CHAT.maxToolsPerRound} tools run for one step and this one was not run. Answer with the results you have, or call it in the next step.`,
});

/**
 * Answers one question and reports it through `emit`: `delta` while text arrives, `status` and
 * `ref` around the tools, and one last `done` or `error`. Never throws, and emits nothing once
 * `signal` is aborted: it then returns at once, also when the model does not listen to the signal.
 *
 * `system` and `tools` are built once and `messages` only grows, so every call of a question
 * repeats the bytes of the call before it: the cached prefix holds and a thinking block that is
 * passed back still belongs to its conversation. What the model returned goes back as it came.
 * What a visitor wrote is in the `user` and `assistant` turns of the request and nowhere else.
 */
export async function runChat(o: {
  request: ChatRequest;
  model: ChatModel;
  data: ToolData;
  /** the visitor's address: the history tool reads under its read limit */
  address: string;
  /** epoch seconds */
  now(): number;
  signal: AbortSignal;
  emit(e: ChatEvent): void;
}): Promise<ChatResult> {
  const { signal } = o;
  let calls = 0;
  /** false when the question is stopped, before or by this event: the caller then returns */
  const emit = (e: ChatEvent): boolean => {
    if (signal.aborted) return false;
    o.emit(e);
    return !signal.aborted;
  };
  const failed = (failure: string): ChatResult => {
    emit({ event: 'error', reason: 'model' });
    return { calls, failure };
  };

  try {
    const system = systemBlocks(o.request.lang, o.now());
    const tools = toolDefinitions();
    const messages: Anthropic.MessageParam[] = o.request.turns.map((turn) => ({ role: turn.role, content: turn.text }));
    /** the outcome of each tool call of this question, by name and input: a call the model repeats is not run again */
    const outcomes = new Map<string, ToolOutcome>();
    const sent = new Set<string>();
    let dataAt: number | null = null;

    for (let call = 1; call <= CHAT.maxModelCalls; call++) {
      if (signal.aborted) return { calls };
      const last = call === CHAT.maxModelCalls;
      calls = call;

      let said = false;
      const stream = o.model.stream({ system, messages, tools, toolChoice: last ? 'none' : 'auto' }, { signal });
      const reader = stream.text[Symbol.asyncIterator]();
      for (;;) {
        const piece = await untilAborted(reader.next(), signal);
        if (piece === ABORTED) return { calls };
        if (piece.done) break;
        if (piece.value === '') continue;
        if (/\S/.test(piece.value)) said = true;
        if (!emit({ event: 'delta', text: piece.value })) return { calls };
      }
      const message = await untilAborted(stream.final(), signal);
      if (message === ABORTED) return { calls };

      // The stop reason decides before any tool runs: a refusal, a cut answer or a paused turn
      // can carry a tool call that is not whole or not meant.
      const stop = message.stop_reason;
      if (stop === 'refusal') {
        emit({ event: 'error', reason: 'refused' });
        return { calls };
      }
      if (stop === 'end_turn' || stop === 'stop_sequence' || stop === 'max_tokens') {
        // an answer without a word is no answer: the output ran out in the thinking, or the turn ended empty
        if (!said) return failed(`stop:${stop}`);
        emit({ event: 'done', stop: stop === 'max_tokens' ? 'max_tokens' : 'end', dataAt, calls });
        return { calls };
      }
      const uses = message.content.filter((block): block is Anthropic.ToolUseBlock => block.type === 'tool_use');
      if (stop !== 'tool_use' || uses.length === 0 || last) return failed(`stop:${word(String(stop))}`);

      messages.push({ role: 'assistant', content: message.content });
      const results: Anthropic.ToolResultBlockParam[] = [];
      for (const [index, use] of uses.entries()) {
        if (index >= CHAT.maxToolsPerRound) {
          results.push({ type: 'tool_result', tool_use_id: use.id, content: TOO_MANY, is_error: true });
          continue;
        }
        if (!emit({ event: 'status', phase: 'tool', ...(isToolName(use.name) ? { tool: use.name } : {}) })) return { calls };
        const key = `${use.name}\n${JSON.stringify(use.input)}`;
        let outcome = outcomes.get(key);
        if (!outcome) {
          const ran = await untilAborted(runTool(use.name, use.input, o.data, { address: o.address }), signal);
          if (ran === ABORTED) return { calls };
          outcome = ran;
          outcomes.set(key, outcome);
        }
        for (const ref of outcome.refs) {
          const id = JSON.stringify(ref);
          if (sent.has(id) || sent.size >= CHAT.maxRefs) continue;
          sent.add(id);
          if (!emit({ event: 'ref', ref })) return { calls };
        }
        if (outcome.dataAt !== null && (dataAt === null || outcome.dataAt < dataAt)) dataAt = outcome.dataAt;
        results.push({ type: 'tool_result', tool_use_id: use.id, content: outcome.content, ...(outcome.isError ? { is_error: true } : {}) });
      }
      // every result of the step in one message, in the order the model asked
      messages.push({ role: 'user', content: results });
      if (!emit({ event: 'status', phase: 'answer' })) return { calls };
    }
    return failed('stop:calls');
  } catch (err) {
    if (signal.aborted) return { calls };
    try {
      return failed(failureOf(err));
    } catch {
      return { calls, failure: failureOf(err) };
    }
  }
}
