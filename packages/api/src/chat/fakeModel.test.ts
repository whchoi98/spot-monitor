import { describe, expect, it } from 'vitest';
import { fakeModel } from './fakeModel.js';
import type { ModelParams } from './model.js';

const params = (question: string, more: Partial<ModelParams> = {}): ModelParams => ({ system: [], tools: [], toolChoice: 'auto', messages: [{ role: 'user', content: question }], ...more });
async function read(stream: { text: AsyncIterable<string>; final(): Promise<{ stop_reason: unknown; content: unknown[] }> }) {
  const chunks: string[] = [];
  for await (const chunk of stream.text) chunks.push(chunk);
  return { chunks, message: await stream.final() };
}
const live = () => new AbortController().signal;

describe('fakeModel with steps', () => {
  it('plays one step per call: the text in pieces, then the message with the same text', async () => {
    const model = fakeModel([{ text: ['Hel', 'lo'] }, { thinking: true, tools: [{ name: 'get_instance', input: { type: 'g6.xlarge' } }] }]);
    const first = await read(model.stream(params('q'), { signal: live() }));
    expect(first.chunks).toEqual(['Hel', 'lo']);
    expect(first.message).toMatchObject({ role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Hello' }] });
    const second = await read(model.stream(params('q'), { signal: live() }));
    expect(second.chunks).toEqual([]);
    expect(second.message.stop_reason).toBe('tool_use');
    expect(second.message.content).toEqual([
      { type: 'thinking', thinking: '', signature: 'fake-signature-2' },
      { type: 'tool_use', id: 'toolu_fake_2_1', name: 'get_instance', input: { type: 'g6.xlarge' } },
    ]);
  });
  it('keeps what each call was given, as it was at that moment', async () => {
    const model = fakeModel([{ text: ['a'] }]);
    const given = params('first');
    const signal = live();
    await read(model.stream(given, { signal }));
    given.messages.push({ role: 'assistant', content: 'later' });
    expect(model.calls).toHaveLength(1);
    expect(model.calls[0]?.params.messages).toEqual([{ role: 'user', content: 'first' }]);
    expect(model.calls[0]?.signal).toBe(signal);
  });
  it('answers without tools when the call may not use any, as the API does', async () => {
    const model = fakeModel([{ tools: [{ name: 'list_models', input: {} }] }]);
    const out = await read(model.stream(params('q', { toolChoice: 'none' }), { signal: live() }));
    expect(out.message.stop_reason).toBe('end_turn');
    expect(out.message.content.some((block) => (block as { type: string }).type === 'tool_use')).toBe(false);
    expect(out.chunks.join('').length).toBeGreaterThan(0);
  });
  it('ends with the stop reason of the step', async () => {
    const out = await read(fakeModel([{ text: ['cut'], stop: 'max_tokens' }]).stream(params('q'), { signal: live() }));
    expect(out.message.stop_reason).toBe('max_tokens');
  });
  it('fails with the status of the step after its text', async () => {
    const stream = fakeModel([{ text: ['half'], fail: { status: 529 } }]).stream(params('q'), { signal: live() });
    const chunks: string[] = [];
    await expect(
      (async () => {
        for await (const chunk of stream.text) chunks.push(chunk);
      })(),
    ).rejects.toMatchObject({ status: 529 });
    expect(chunks).toEqual(['half']);
    await expect(stream.final()).rejects.toMatchObject({ status: 529 });
  });
  it('waits before its text and stops waiting when the call is aborted', async () => {
    const controller = new AbortController();
    const stream = fakeModel([{ text: ['late'], delayMs: 60_000 }]).stream(params('q'), { signal: controller.signal });
    const reading = read(stream);
    controller.abort();
    await expect(reading).rejects.toMatchObject({ name: 'AbortError' });
  });
  it('answers plainly once the steps are used up', async () => {
    const model = fakeModel([{ text: ['one'] }]);
    await read(model.stream(params('q'), { signal: live() }));
    const out = await read(model.stream(params('q'), { signal: live() }));
    expect(out.message.stop_reason).toBe('end_turn');
    expect(out.chunks.join('').length).toBeGreaterThan(0);
  });
});

describe('fakeModel without steps', () => {
  it('searches for a question about prices and answers from the result', async () => {
    for (const question of ['What is the cheapest price?', '가장 저렴한 가격은?']) {
      const model = fakeModel();
      const first = await read(model.stream(params(question), { signal: live() }));
      expect(first.message.stop_reason, question).toBe('tool_use');
      const use = first.message.content.find((block) => (block as { type: string }).type === 'tool_use') as { id: string; name: string; input: unknown };
      expect(use).toMatchObject({ name: 'search_instances', input: { sort: 'price' } });
      // like the model, it says a few words before the call
      expect(first.chunks.join('').length).toBeGreaterThan(0);

      const result = JSON.stringify({ total: 1, rows: [{ type: 'm7g.large', region: 'ap-northeast-2', spot: 0.031 }] });
      const second = await read(
        model.stream(
          params(question, {
            messages: [
              { role: 'user', content: question },
              { role: 'assistant', content: [{ type: 'tool_use', id: use.id, name: use.name, input: use.input }] },
              { role: 'user', content: [{ type: 'tool_result', tool_use_id: use.id, content: result }] },
            ],
          }),
          { signal: live() },
        ),
      );
      expect(second.message.stop_reason).toBe('end_turn');
      const text = second.chunks.join('');
      expect(text).toContain('m7g.large');
      expect(text).toContain('0.031');
      expect(second.chunks.length).toBeGreaterThan(1);
    }
  });
  it('answers any other question without a tool, in the language of the question', async () => {
    const english = await read(fakeModel().stream(params('hello'), { signal: live() }));
    expect(english.message.stop_reason).toBe('end_turn');
    expect(english.chunks.join('')).toMatch(/^[\x20-\x7e]+$/);
    const korean = await read(fakeModel().stream(params('안녕하세요'), { signal: live() }));
    expect(korean.chunks.join('')).toMatch(/[가-힣]/);
  });
  it('says that nothing was found when the search has no row', async () => {
    const out = await read(
      fakeModel().stream(
        params('price', {
          messages: [
            { role: 'user', content: 'price' },
            { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'search_instances', input: {} }] },
            { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '{"error":"catalog-not-ready"}', is_error: true }] },
          ],
        }),
        { signal: live() },
      ),
    );
    expect(out.message.stop_reason).toBe('end_turn');
    expect(out.chunks.join('').length).toBeGreaterThan(0);
  });
});
