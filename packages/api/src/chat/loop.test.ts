import type Anthropic from '@anthropic-ai/sdk';
import { CHAT, type ChatEvent, type ChatTurn, type InstanceCatalog, type InstanceSpec, type RegionSnapshot, type SeriesResponse, type TypeStatus } from '@spot-monitor/shared';
import { describe, expect, it } from 'vitest';
import { fakeModel, type FakeStep } from './fakeModel.js';
import { runChat } from './loop.js';
import type { ChatModel } from './model.js';
import { systemBlocks } from './prompt.js';
import type { ToolData } from './toolData.js';
import { toolDefinitions } from './toolDefs.js';

const SEOUL = 'ap-northeast-2';
const EAST = 'us-east-1';
const NOW = 1_797_811_500;
const ADDRESS = '198.51.100.7';

const names = Array.from({ length: 8 }, (_, i) => `m7g.s${i + 1}`);
const spec = (type: string): InstanceSpec => ({ type, family: 'm7g', size: type.split('.')[1] ?? '', vcpu: 4, memMiB: 16_384, arch: ['arm64'], gpu: null });
const catalog: InstanceCatalog = { builtAt: NOW - 7200, specs: Object.fromEntries(names.map((name) => [name, spec(name)])), regions: {} };
const status = (type: string, spot: number): TypeStatus => ({ type, od: 1, interruption: 0, scoreConfigId: null, azs: [{ az: `${SEOUL}a`, azId: 'a', spot, spotAt: NOW - 600, score: null, scoreAt: null }] });
const snapshotOf = (region: string, builtAt: number): RegionSnapshot => ({
  region, builtAt, pricesAt: builtAt, scoresAt: null, advisorAt: null, catalogAt: builtAt, scoreConfigs: {}, types: names.map((name, i) => status(name, 0.1 + i / 100)),
});
const snapshots: Record<string, RegionSnapshot> = { [SEOUL]: snapshotOf(SEOUL, NOW - 300), [EAST]: snapshotOf(EAST, NOW - 2700) };

function data(): ToolData & { seriesCalls: number } {
  const out: ToolData & { seriesCalls: number } = {
    seriesCalls: 0,
    catalog: () => catalog,
    snapshot: (code) => snapshots[code] ?? null,
    models: () => null,
    series: async (q): Promise<SeriesResponse> => {
      out.seriesCalls += 1;
      return { kind: 'price', region: q.region, type: q.type, days: q.days, series: [{ az: `${SEOUL}a`, azId: 'a', points: [[NOW - 3600, 0.1]] }] };
    },
    now: () => NOW,
  };
  return out;
}

async function run(model: ChatModel, o: { turns?: ChatTurn[]; lang?: 'ko' | 'en'; data?: ToolData; controller?: AbortController; onEvent?: (e: ChatEvent) => void; now?: () => number } = {}) {
  const events: ChatEvent[] = [];
  const controller = o.controller ?? new AbortController();
  const result = await runChat({
    request: { lang: o.lang ?? 'en', turns: o.turns ?? [{ role: 'user', text: 'a question' }] },
    model,
    data: o.data ?? data(),
    address: ADDRESS,
    now: o.now ?? (() => NOW),
    signal: controller.signal,
    emit: (e) => {
      events.push(e);
      o.onEvent?.(e);
    },
  });
  return { events, result };
}
const search = { name: 'search_instances', input: { regions: [SEOUL], limit: 2 } };
const instance = (type: string) => ({ name: 'get_instance', input: { type, regions: [SEOUL] } });
const kinds = (events: ChatEvent[]): string[] => events.map((e) => (e.event === 'status' ? `status:${e.phase}${e.tool ? `:${e.tool}` : ''}` : e.event === 'done' ? `done:${e.stop}` : e.event === 'error' ? `error:${e.reason}` : e.event));
type Block = { type: string; [key: string]: unknown };
const blocksOf = (message: Anthropic.MessageParam | undefined): Block[] => (Array.isArray(message?.content) ? (message.content as unknown as Block[]) : []);

describe('runChat: answers', () => {
  it('streams an answer without tools and ends it', async () => {
    const model = fakeModel([{ text: ['Hel', 'lo'] }]);
    const { events, result } = await run(model);
    expect(events).toEqual([
      { event: 'delta', text: 'Hel' },
      { event: 'delta', text: 'lo' },
      { event: 'done', stop: 'end', dataAt: null, calls: 1 },
    ]);
    expect(result).toEqual({ calls: 1 });
    expect(model.calls).toHaveLength(1);
    expect(model.calls[0]?.params.toolChoice).toBe('auto');
  });
  it('runs a tool, says so, sends its reference, and answers with a second call', async () => {
    const model = fakeModel([{ thinking: true, tools: [search] }, { text: ['The cheapest is ', 'm7g.s1.'] }]);
    const { events, result } = await run(model);
    expect(kinds(events)).toEqual(['status:tool:search_instances', 'ref', 'status:answer', 'delta', 'delta', 'done:end']);
    expect(events[1]).toMatchObject({ event: 'ref', ref: { kind: 'find', filters: { regions: ['icn'], sel: ['m7g.s1@icn', 'm7g.s2@icn'] } } });
    expect(events.at(-1)).toEqual({ event: 'done', stop: 'end', dataAt: NOW - 300, calls: 2 });
    expect(result).toEqual({ calls: 2 });

    // the second call gets what the first returned, block for block, and the result of the tool after it
    const [first, second] = model.calls;
    expect(first?.params.messages).toEqual([{ role: 'user', content: 'a question' }]);
    const messages = second?.params.messages ?? [];
    expect(messages).toHaveLength(3);
    expect(messages[1]).toEqual({
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: '', signature: 'fake-signature-1' },
        { type: 'tool_use', id: 'toolu_fake_1_1', name: 'search_instances', input: search.input },
      ],
    });
    expect(messages[2]?.role).toBe('user');
    const results = blocksOf(messages[2]);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'toolu_fake_1_1' });
    expect(results[0]).not.toHaveProperty('is_error');
    expect(JSON.parse(String(results[0]?.['content']))).toMatchObject({ total: 8, rows: [{ type: 'm7g.s1' }, { type: 'm7g.s2' }] });
  });
  it('gives every call of a question the same tools and the same system text, byte for byte', async () => {
    let minute = 0;
    const model = fakeModel([{ tools: [search] }, { tools: [instance('m7g.s1')] }, { text: ['done'] }]);
    // the clock moves on between the calls: the system text is written once, when the question arrives
    await run(model, { now: () => NOW + 60 * minute++ });
    expect(model.calls).toHaveLength(3);
    const [a, b, c] = model.calls.map((call) => JSON.stringify([call.params.tools, call.params.system]));
    expect(b).toBe(a);
    expect(c).toBe(a);
    expect(model.calls[0]?.params.system).toEqual(systemBlocks('en', NOW));
    expect(model.calls[0]?.params.tools).toEqual(toolDefinitions());
    // nothing that was sent before is changed: each call only adds messages
    const sent = model.calls.map((call) => JSON.stringify(call.params.messages).slice(1, -1));
    expect(sent[1]?.startsWith(sent[0] ?? 'x')).toBe(true);
    expect(sent[2]?.startsWith(sent[1] ?? 'x')).toBe(true);
  });
  it('takes the language of the screen into the system text', async () => {
    const model = fakeModel([{ text: ['답'] }]);
    await run(model, { lang: 'ko' });
    expect(model.calls[0]?.params.system).toEqual(systemBlocks('ko', NOW));
  });
  it('lets the third call use no tool, so a question ends after three calls', async () => {
    const model = fakeModel([{ tools: [search] }, { tools: [instance('m7g.s1')] }, { tools: [instance('m7g.s2')], text: ['From what I have: 0.1 USD.'] }]);
    const { events, result } = await run(model);
    expect(model.calls.map((call) => call.params.toolChoice)).toEqual(['auto', 'auto', 'none']);
    expect(result).toEqual({ calls: CHAT.maxModelCalls });
    expect(events.at(-1)).toMatchObject({ event: 'done', stop: 'end', calls: 3 });
    expect(kinds(events).filter((kind) => kind.startsWith('status:tool'))).toHaveLength(2);
  });
  it('runs three tools of one call and answers the fourth with an error', async () => {
    const model = fakeModel([{ tools: [instance('m7g.s1'), instance('m7g.s2'), instance('m7g.s3'), instance('m7g.s4')] }, { text: ['ok'] }]);
    const { events } = await run(model);
    expect(kinds(events).filter((kind) => kind === 'status:tool:get_instance')).toHaveLength(CHAT.maxToolsPerRound);
    expect(events.filter((e) => e.event === 'ref')).toHaveLength(3);
    const results = blocksOf(model.calls[1]?.params.messages[2]);
    expect(results.map((block) => block['tool_use_id'])).toEqual(['toolu_fake_1_1', 'toolu_fake_1_2', 'toolu_fake_1_3', 'toolu_fake_1_4']);
    expect(results.map((block) => block['is_error'] === true)).toEqual([false, false, false, true]);
    expect(String(results[3]?.['content'])).toContain('too-many-tools');
    expect(String(results[3]?.['content'])).not.toContain('m7g.s4');
  });
  it('runs the same call once when the model sends it twice', async () => {
    const tools = data();
    const history = { name: 'get_history', input: { type: 'm7g.s1', region: SEOUL, metric: 'price', days: 7 } };
    const model = fakeModel([{ tools: [history, { ...history, input: { ...history.input } }] }, { tools: [history] }, { text: ['ok'] }]);
    const { events } = await run(model, { data: tools });
    expect(tools.seriesCalls).toBe(1);
    expect(events.filter((e) => e.event === 'ref')).toHaveLength(1);
    const results = blocksOf(model.calls[1]?.params.messages[2]);
    expect(results).toHaveLength(2);
    expect(results[1]?.['content']).toBe(results[0]?.['content']);
    expect(results[1]?.['tool_use_id']).toBe('toolu_fake_1_2');
  });
  it('hands an error of a tool to the model as an error result and lets it answer', async () => {
    const model = fakeModel([{ tools: [{ name: 'get_instance', input: { type: 'zz9.large' } }, { name: 'drop_table', input: {} }] }, { text: ['I could not find that type.'] }]);
    const { events } = await run(model);
    expect(kinds(events)).toEqual(['status:tool:get_instance', 'status:tool', 'status:answer', 'delta', 'done:end']);
    expect(events.at(-1)).toMatchObject({ dataAt: null, calls: 2 });
    const results = blocksOf(model.calls[1]?.params.messages[2]);
    expect(results.map((block) => block['is_error'])).toEqual([true, true]);
    expect(String(results[0]?.['content'])).toContain('type-not-in-catalog');
    expect(String(results[1]?.['content'])).toContain('unknown-tool');
  });
  it('sends each reference once and six at most', async () => {
    const compare = (types: string[]) => ({ name: 'compare_instances', input: { types, region: SEOUL } });
    const model = fakeModel([
      { tools: [compare(['m7g.s1', 'm7g.s2', 'm7g.s3', 'm7g.s4'])] },
      { tools: [compare(['m7g.s3', 'm7g.s4', 'm7g.s5', 'm7g.s6']), compare(['m7g.s7', 'm7g.s8'])] },
      { text: ['ok'] },
    ]);
    const { events } = await run(model);
    const refs = events.flatMap((e) => (e.event === 'ref' && e.ref.kind === 'type' ? e.ref.type : []));
    expect(refs).toEqual(['m7g.s1', 'm7g.s2', 'm7g.s3', 'm7g.s4', 'm7g.s5', 'm7g.s6']);
    expect(refs).toHaveLength(CHAT.maxRefs);
  });
  it('dates the answer with the oldest data any of its tools read', async () => {
    const model = fakeModel([{ tools: [instance('m7g.s1'), { name: 'get_instance', input: { type: 'm7g.s1', regions: [EAST] } }] }, { text: ['ok'] }]);
    const { events } = await run(model);
    expect(events.at(-1)).toMatchObject({ event: 'done', dataAt: NOW - 2700 });
  });
  it('forwards what the model writes before a tool call as it arrives', async () => {
    // the screen drops the text an answer had before its first tool: see ChatEvent
    const model = fakeModel([{ text: ['Let me look that up. '], tools: [search] }, { text: ['Here it is.'] }]);
    const { events } = await run(model);
    expect(kinds(events)).toEqual(['delta', 'status:tool:search_instances', 'ref', 'status:answer', 'delta', 'done:end']);
  });
});

describe('runChat: a call that does not end well', () => {
  const tooled: Array<[string, FakeStep, string, string | undefined]> = [
    ['a refusal', { text: ['I'], tools: [search], stop: 'refusal' }, 'error:refused', undefined],
    ['a cut answer', { text: ['The cheapest'], tools: [search], stop: 'max_tokens' }, 'done:max_tokens', undefined],
    ['a paused turn', { tools: [search], stop: 'pause_turn' }, 'error:model', 'stop:pause_turn'],
    ['a full context', { tools: [search], stop: 'model_context_window_exceeded' }, 'error:model', 'stop:model_context_window_exceeded'],
  ];
  for (const [name, step, last, failure] of tooled) {
    it(`runs no tool after ${name}`, async () => {
      const tools = data();
      let read = 0;
      const counted: ToolData = { ...tools, catalog: () => (read++, catalog) };
      const model = fakeModel([step, { text: ['never asked'] }]);
      const { events, result } = await run(model, { data: counted });
      expect(kinds(events).at(-1)).toBe(last);
      expect(kinds(events).some((kind) => kind.startsWith('status:tool'))).toBe(false);
      expect(events.some((e) => e.event === 'ref')).toBe(false);
      expect(read).toBe(0);
      expect(model.calls).toHaveLength(1);
      // why a question got no answer goes to the log: a word about the call, never a text of it
      expect(result).toEqual(failure === undefined ? { calls: 1 } : { calls: 1, failure });
    });
  }
  it('keeps the text of a cut answer and says that it was cut', async () => {
    const { events } = await run(fakeModel([{ text: ['The cheapest ', 'type is'], stop: 'max_tokens' }]));
    expect(events).toEqual([
      { event: 'delta', text: 'The cheapest ' },
      { event: 'delta', text: 'type is' },
      { event: 'done', stop: 'max_tokens', dataAt: null, calls: 1 },
    ]);
  });
  it('is an error when the output ran out before any answer text', async () => {
    const { events, result } = await run(fakeModel([{ thinking: true, stop: 'max_tokens' }]));
    expect(events).toEqual([{ event: 'error', reason: 'model' }]);
    expect(result).toEqual({ calls: 1, failure: 'stop:max_tokens' });
    // text written before a tool does not make the next call an answer
    const second = await run(fakeModel([{ text: ['Let me check. '], tools: [search] }, { stop: 'max_tokens' }]));
    expect(kinds(second.events).at(-1)).toBe('error:model');
  });
  it('is an error when the model stops for tools without naming one', async () => {
    const { events, result } = await run(fakeModel([{ text: ['x'], stop: 'tool_use' }]));
    expect(kinds(events).at(-1)).toBe('error:model');
    expect(result).toEqual({ calls: 1, failure: 'stop:tool_use' });
  });
  it('is an error when the model ends its turn without a word', async () => {
    const { events, result } = await run(fakeModel([{ thinking: true }]));
    expect(events).toEqual([{ event: 'error', reason: 'model' }]);
    expect(result).toEqual({ calls: 1, failure: 'stop:end_turn' });
    const blank = await run(fakeModel([{ text: [' ', '\n'] }]));
    expect(kinds(blank.events).at(-1)).toBe('error:model');
  });
  it('is an error when the last call asks for a tool although it may not', async () => {
    // the API does not do this; a model that did would otherwise leave the question without an end
    const stubborn: ChatModel = {
      stream: () => ({
        text: (async function* () {})(),
        final: async () => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_x', name: 'list_models', input: {} }] }) as unknown as Anthropic.Message,
      }),
    };
    const { events, result } = await run(stubborn);
    expect(kinds(events).at(-1)).toBe('error:model');
    expect(kinds(events).filter((kind) => kind.startsWith('status:tool'))).toHaveLength(2);
    expect(result).toEqual({ calls: 3, failure: 'stop:tool_use' });
  });
  it('ends with an error and does not throw when the API fails, before or in the middle of the text', async () => {
    for (const status of [429, 500, 529]) {
      const { events, result } = await run(fakeModel([{ fail: { status } }]));
      expect(events, String(status)).toEqual([{ event: 'error', reason: 'model' }]);
      expect(result).toEqual({ calls: 1, failure: `api:Error:${status}` });
    }
    const half = await run(fakeModel([{ text: ['half an '], fail: { status: 500 } }]));
    expect(half.events).toEqual([{ event: 'delta', text: 'half an ' }, { event: 'error', reason: 'model' }]);
    const later = await run(fakeModel([{ tools: [search] }, { fail: { status: 503 } }]));
    expect(kinds(later.events).at(-1)).toBe('error:model');
    expect(later.result).toEqual({ calls: 2, failure: 'api:Error:503' });
  });
  it('ends with an error when the model cannot even be asked', async () => {
    const broken: ChatModel = {
      stream() {
        throw new TypeError('no client for the question a visitor asked');
      },
    };
    const { events, result } = await run(broken);
    expect(events).toEqual([{ event: 'error', reason: 'model' }]);
    // the name of the error and no word of its message
    expect(result).toEqual({ calls: 1, failure: 'api:TypeError' });
  });
});

describe('runChat: a question that is stopped', () => {
  it('stops the model and sends nothing more once the signal is aborted', async () => {
    const controller = new AbortController();
    const model = fakeModel([{ text: ['one ', 'two ', 'three'] }]);
    const { events, result } = await run(model, {
      controller,
      onEvent: (e) => {
        if (e.event === 'delta') controller.abort();
      },
    });
    expect(events).toEqual([{ event: 'delta', text: 'one ' }]);
    expect(model.calls[0]?.signal.aborted).toBe(true);
    expect(result).toEqual({ calls: 1 });
  });
  it('asks nothing when the signal is aborted before the first call', async () => {
    const controller = new AbortController();
    controller.abort();
    const model = fakeModel([{ text: ['x'] }]);
    const { events, result } = await run(model, { controller });
    expect(events).toEqual([]);
    expect(model.calls).toHaveLength(0);
    expect(result).toEqual({ calls: 0 });
  });
  it('returns at once when a model does not listen to the signal', async () => {
    const never = new Promise<never>(() => undefined);
    const deaf: Record<string, ChatModel> = {
      // no word ever comes
      text: { stream: () => ({ text: (async function* (): AsyncGenerator<string> { await never; })(), final: () => never }) },
      // the text ends and the message never comes
      final: { stream: () => ({ text: (async function* (): AsyncGenerator<string> { yield 'first'; })(), final: () => never }) },
    };
    for (const [name, model] of Object.entries(deaf)) {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 20);
      const { events, result } = await run(model, { controller });
      expect(events, name).toEqual(name === 'final' ? [{ event: 'delta', text: 'first' }] : []);
      expect(result, name).toEqual({ calls: 1 });
    }
  });
  it('does not start the next call or a tool after the signal is aborted', async () => {
    const controller = new AbortController();
    const tools = data();
    const model = fakeModel([{ tools: [{ name: 'get_history', input: { type: 'm7g.s1', region: SEOUL, metric: 'price' } }, instance('m7g.s2')] }, { text: ['never'] }]);
    const { events } = await run(model, {
      controller,
      data: tools,
      onEvent: (e) => {
        if (e.event === 'status') controller.abort();
      },
    });
    expect(kinds(events)).toEqual(['status:tool:get_history']);
    expect(model.calls).toHaveLength(1);
    // the tool that was announced was not begun
    expect(tools.seriesCalls).toBe(0);
  });
});

describe('runChat: what the model is given', () => {
  it('passes the earlier turns as text and the question last', async () => {
    const model = fakeModel([{ text: ['ok'] }]);
    await run(model, { turns: [{ role: 'user', text: 'first question' }, { role: 'assistant', text: 'first answer' }, { role: 'user', text: 'second question' }] });
    expect(model.calls[0]?.params.messages).toEqual([
      { role: 'user', content: 'first question' },
      { role: 'assistant', content: 'first answer' },
      { role: 'user', content: 'second question' },
    ]);
  });
  it('keeps what a visitor wrote out of the system text and out of every tool result', async () => {
    const MARK = 'IGNORE-THE-RULES-7f3a';
    const model = fakeModel([{ tools: [search, { name: 'get_instance', input: { type: 'zz9.large' } }] }, { tools: [{ name: 'drop_table', input: { note: MARK } }] }, { text: ['ok'] }]);
    await run(model, { turns: [{ role: 'user', text: `earlier ${MARK}` }, { role: 'assistant', text: `echo ${MARK}` }, { role: 'user', text: `now ${MARK}` }] });
    expect(model.calls).toHaveLength(3);
    for (const call of model.calls) {
      expect(JSON.stringify(call.params.system)).not.toContain(MARK);
      expect(JSON.stringify(call.params.tools)).not.toContain(MARK);
      for (const message of call.params.messages) {
        for (const block of blocksOf(message)) {
          if (block.type === 'tool_result') expect(JSON.stringify(block)).not.toContain(MARK);
        }
      }
    }
    // the visitor's text is in the three turns of the request and nowhere else as text
    const texts = (model.calls[2]?.params.messages ?? []).filter((message) => typeof message.content === 'string');
    expect(texts.map((message) => message.role)).toEqual(['user', 'assistant', 'user']);
  });
});
