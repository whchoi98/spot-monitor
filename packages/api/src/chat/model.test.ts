import type Anthropic from '@anthropic-ai/sdk';
import { CHAT } from '@spot-monitor/shared';
import { describe, expect, it } from 'vitest';
import { CHAT_DEFAULTS } from '../config.js';
import { bedrockModel, type ModelParams } from './model.js';

const message = { id: 'msg_1', type: 'message', role: 'assistant', model: 'm', content: [{ type: 'text', text: 'Hello' }], stop_reason: 'end_turn', stop_sequence: null } as unknown as Anthropic.Message;
const events = [
  { type: 'message_start' },
  { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'hidden reasoning' } },
  { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Hel' } },
  { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'lo' } },
  { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"type":' } },
  { type: 'message_stop' },
] as unknown as Anthropic.MessageStreamEvent[];

function client() {
  const seen: Array<{ body: Record<string, unknown>; options: Record<string, unknown> }> = [];
  return {
    seen,
    messages: {
      stream(body: Record<string, unknown>, options: Record<string, unknown>) {
        seen.push({ body, options });
        return {
          async *[Symbol.asyncIterator]() {
            yield* events;
          },
          finalMessage: async () => message,
        };
      },
    },
  };
}
const params: ModelParams = {
  system: [{ type: 'text', text: 'rules', cache_control: { type: 'ephemeral' } }],
  messages: [{ role: 'user', content: 'a question' }],
  tools: [{ name: 'list_models', description: 'd', input_schema: { type: 'object', properties: {} } }],
  toolChoice: 'auto',
};

describe('bedrockModel', () => {
  it('asks the configured model with the limits of the chat and nothing a request does not need', () => {
    const fake = client();
    const signal = new AbortController().signal;
    bedrockModel({ region: 'ap-northeast-2', chat: { ...CHAT_DEFAULTS, model: 'global.anthropic.claude-haiku-5-5', effort: 'medium', thinking: 'disabled' }, client: fake }).stream(params, { signal });
    expect(fake.seen).toHaveLength(1);
    const { body, options } = fake.seen[0] ?? { body: {}, options: {} };
    expect(Object.keys(body).sort()).toEqual(['max_tokens', 'messages', 'model', 'output_config', 'system', 'thinking', 'tools']);
    expect(body).toMatchObject({ model: 'global.anthropic.claude-haiku-5-5', max_tokens: CHAT.maxOutputTokens, output_config: { effort: 'medium' }, thinking: { type: 'disabled' } });
    // what the loop built goes out as it is: the cached prefix depends on it
    expect(body['system']).toBe(params.system);
    expect(body['messages']).toBe(params.messages);
    expect(body['tools']).toBe(params.tools);
    for (const absent of ['temperature', 'top_p', 'top_k', 'metadata', 'tool_choice', 'stop_sequences']) expect(body, absent).not.toHaveProperty(absent);
    expect(options).toEqual({ signal, timeout: CHAT.callTimeoutSec * 1000, maxRetries: 1 });
  });
  it('leaves thinking at the default of the model unless the configuration turns it off', () => {
    const fake = client();
    bedrockModel({ region: 'ap-northeast-2', chat: { ...CHAT_DEFAULTS, effort: 'low', thinking: 'adaptive' }, client: fake }).stream(params, { signal: new AbortController().signal });
    expect(fake.seen[0]?.body).not.toHaveProperty('thinking');
    expect(fake.seen[0]?.body['output_config']).toEqual({ effort: 'low' });
  });
  it('forbids tools only on a call that may not use them', () => {
    const fake = client();
    bedrockModel({ region: 'ap-northeast-2', chat: CHAT_DEFAULTS, client: fake }).stream({ ...params, toolChoice: 'none' }, { signal: new AbortController().signal });
    expect(fake.seen[0]?.body['tool_choice']).toEqual({ type: 'none' });
    // the tools stay in the request: taking them out would change the cached prefix
    expect(fake.seen[0]?.body['tools']).toBe(params.tools);
  });
  it('hands on the answer text as it arrives and nothing of the thinking or of a tool input', async () => {
    const stream = bedrockModel({ region: 'ap-northeast-2', chat: CHAT_DEFAULTS, client: client() }).stream(params, { signal: new AbortController().signal });
    const chunks: string[] = [];
    for await (const chunk of stream.text) chunks.push(chunk);
    expect(chunks).toEqual(['Hel', 'lo']);
    expect(await stream.final()).toBe(message);
  });
  it('builds no client before the first call', () => {
    // no credentials and no network here: only a call would need them
    expect(() => bedrockModel({ region: 'ap-northeast-2', chat: CHAT_DEFAULTS })).not.toThrow();
  });
});
