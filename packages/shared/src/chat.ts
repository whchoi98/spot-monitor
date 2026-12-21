import type { FindFilters } from './finder.js';

// The chat: what the browser sends to POST /api/chat and the events the answer streams back.
// The API and the web app read the same types and the same numbers.

/** The numbers of the chat. Limits that a deployment may change (questions per visitor, per day) are configuration, not here. */
export const CHAT = {
  /** characters of one question */
  maxQuestionChars: 500,
  /** earlier turns sent along with a question */
  maxTurns: 6,
  /** characters of those earlier turns together */
  maxHistoryChars: 4000,
  /** model calls for one question */
  maxModelCalls: 3,
  /** tools run for one model call; a call asking for more gets an error result for the rest */
  maxToolsPerRound: 3,
  /** output tokens of one model call */
  maxOutputTokens: 1200,
  /** characters of one tool result, about 2,000 tokens */
  maxResultChars: 6000,
  /** rows of one tool result */
  maxRows: 20,
  /** screen references sent for one question */
  maxRefs: 6,
  /** seconds between two comment lines that keep the connection open */
  heartbeatSec: 10,
  /** seconds one model call may take */
  callTimeoutSec: 20,
  /** seconds one question may take */
  totalTimeoutSec: 40,
} as const;

/** The tools of the chat, in the order the model is given them. */
export const TOOL_NAMES = ['search_instances', 'get_instance', 'compare_instances', 'get_history', 'find_gpu_for_model', 'list_models', 'get_forecast'] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

/** One turn of the conversation as the browser keeps it: text only. */
export interface ChatTurn {
  role: 'user' | 'assistant';
  text: string;
}

/** The body of POST /api/chat: the language of the screen, the earlier turns and, last, the new question. */
export interface ChatRequest {
  lang: 'ko' | 'en';
  turns: ChatTurn[];
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const onlyKeys = (value: Record<string, unknown>, names: readonly string[]): boolean => Object.keys(value).every((key) => names.includes(key));

function parseTurn(raw: unknown): ChatTurn | null {
  if (!isObject(raw) || !onlyKeys(raw, ['role', 'text'])) return null;
  const { role, text } = raw;
  if ((role !== 'user' && role !== 'assistant') || typeof text !== 'string' || text.trim() === '') return null;
  return { role, text };
}

/**
 * The request a body holds, as a copy; null when it is not one. The first and the last turn are the
 * user's, the last is the question (500 characters at most), at most six turns come before it with
 * 4,000 characters together, no turn is empty and no field is unknown. Never throws.
 */
export function parseChatRequest(raw: unknown): ChatRequest | null {
  if (!isObject(raw) || !onlyKeys(raw, ['lang', 'turns'])) return null;
  const { lang, turns: list } = raw;
  if ((lang !== 'ko' && lang !== 'en') || !Array.isArray(list) || list.length < 1 || list.length > CHAT.maxTurns + 1) return null;
  const turns: ChatTurn[] = [];
  for (const item of list) {
    const turn = parseTurn(item);
    if (!turn) return null;
    turns.push(turn);
  }
  const question = turns[turns.length - 1];
  if (!question || question.role !== 'user' || question.text.length > CHAT.maxQuestionChars || turns[0]?.role !== 'user') return null;
  let history = 0;
  for (const turn of turns.slice(0, -1)) history += turn.text.length;
  return history > CHAT.maxHistoryChars ? null : { lang, turns };
}

/**
 * A place on the screen that shows what a tool read: the finder with conditions and selected rows,
 * the GPU screen with a model, the screen of one type, the forecast of one type.
 */
export type ChatRef =
  | { kind: 'find'; filters: FindFilters }
  | { kind: 'gpu'; model: string; variant: string | null; context: number; concurrency: number; region: string }
  | { kind: 'type'; type: string; region: string | null }
  | { kind: 'forecast'; type: string; region: string };

/**
 * Why a question got no answer. Before the stream starts the reason is the `error` field of a JSON
 * answer with a status code; after that it comes in an `error` event.
 */
export type ChatErrorReason =
  | 'rate-limited'
  | 'daily-limit'
  | 'busy'
  | 'no-visitor'
  | 'bad-request'
  | 'chat-off'
  | 'refused'
  | 'model'
  | 'timeout'
  | 'restarting'
  | 'unavailable';

/**
 * One event of the answer stream. `done` and `error` end it; `dataAt` is the oldest collection time the tools read, in epoch seconds.
 *
 * `status` says what the answer waits for: `start` when the stream opens, `tool` before each tool
 * runs (with its name when it is one of the chat's) and `answer` when the results go back to the
 * model. `delta` texts are handed on as they arrive, also the few words a model writes before it
 * calls a tool. The text an answer has before its first `status` `tool` is not part of the answer:
 * the screen drops it when that event comes. Text before a later tool stays. After `error` the
 * screen drops the whole text of the answer; after `done` with `max_tokens` it keeps the text and
 * marks it as cut.
 */
export type ChatEvent =
  | { event: 'status'; phase: 'start' | 'tool' | 'answer'; tool?: ToolName }
  | { event: 'delta'; text: string }
  | { event: 'ref'; ref: ChatRef }
  | { event: 'done'; stop: 'end' | 'max_tokens'; dataAt: number | null; calls: number }
  | { event: 'error'; reason: ChatErrorReason };
