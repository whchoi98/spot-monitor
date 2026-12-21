import { AnthropicBedrock } from '@anthropic-ai/bedrock-sdk';
import type Anthropic from '@anthropic-ai/sdk';
import { CHAT } from '@spot-monitor/shared';
import type { Config } from '../config.js';

// The model as the loop sees it: one streamed call. The loop decides what a call is given and
// what happens with its answer; this file decides how the call is made.

/** What one call is given. The loop builds `system` and `tools` once per question and only adds to `messages`. */
export interface ModelParams {
  system: Anthropic.TextBlockParam[];
  messages: Anthropic.MessageParam[];
  tools: Anthropic.Tool[];
  /** none: the call has to answer with what it has */
  toolChoice: 'auto' | 'none';
}

export interface ModelStream {
  /** the answer text as it arrives; throws when the call fails or is aborted */
  text: AsyncIterable<string>;
  /** the whole message, once the text has ended */
  final(): Promise<Anthropic.Message>;
}

export interface ChatModel {
  stream(params: ModelParams, o: { signal: AbortSignal }): ModelStream;
}

/** The request body. A field that is not here is not sent: no sampling value, no metadata, nothing about the visitor. */
type ModelBody = {
  model: string;
  max_tokens: number;
  system: Anthropic.TextBlockParam[];
  messages: Anthropic.MessageParam[];
  tools: Anthropic.Tool[];
  output_config: { effort: 'low' | 'medium' };
  thinking?: { type: 'disabled' };
  tool_choice?: { type: 'none' };
};
type CallOptions = { signal: AbortSignal; timeout: number; maxRetries: number };

/** The part of the SDK client this file uses. */
export interface ModelClient {
  messages: {
    stream(body: ModelBody, options: CallOptions): AsyncIterable<Anthropic.MessageStreamEvent> & { finalMessage(): Promise<Anthropic.Message> };
  };
}

/** A try that has not begun to answer after 20 seconds is given up, and a try that failed before it answered is made once more. */
const RETRIES = 1;

/**
 * Haiku on Amazon Bedrock. The body is the one measured on 2026-12-21: the effort of the
 * configuration, thinking left at the model's default unless the configuration turns it off, and
 * `tool_choice` only on a call that may not use tools (the tools stay, the cached prefix depends
 * on them). The client is built on the first call, so an app that never asks needs no credentials.
 */
export function bedrockModel(o: { region: string; chat: Config['chat']; client?: ModelClient }): ChatModel {
  let client = o.client;
  return {
    stream(params, { signal }) {
      client ??= new AnthropicBedrock({ awsRegion: o.region });
      const body: ModelBody = {
        model: o.chat.model,
        max_tokens: CHAT.maxOutputTokens,
        system: params.system,
        messages: params.messages,
        tools: params.tools,
        output_config: { effort: o.chat.effort },
        ...(o.chat.thinking === 'disabled' ? { thinking: { type: 'disabled' as const } } : {}),
        ...(params.toolChoice === 'none' ? { tool_choice: { type: 'none' as const } } : {}),
      };
      const stream = client.messages.stream(body, { signal, timeout: CHAT.callTimeoutSec * 1000, maxRetries: RETRIES });
      return {
        text: (async function* () {
          for await (const event of stream) {
            if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') yield event.delta.text;
          }
        })(),
        final: () => stream.finalMessage(),
      };
    },
  };
}
