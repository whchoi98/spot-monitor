import { describe, expect, it } from 'vitest';
import { HEARTBEAT, encodeEvent } from './sse.js';

describe('encodeEvent', () => {
  it('writes the name of the event and its fields as one line of JSON', () => {
    expect(encodeEvent({ event: 'status', phase: 'start' })).toBe('event: status\ndata: {"phase":"start"}\n\n');
    expect(encodeEvent({ event: 'done', stop: 'end', dataAt: 1797811200, calls: 2 })).toBe('event: done\ndata: {"stop":"end","dataAt":1797811200,"calls":2}\n\n');
    expect(encodeEvent({ event: 'error', reason: 'timeout' })).toBe('event: error\ndata: {"reason":"timeout"}\n\n');
  });
  it('keeps a text with line breaks on one data line', () => {
    const out = encodeEvent({ event: 'delta', text: 'line 1\nline 2\r\n\nevent: done' });
    expect(out).toBe('event: delta\ndata: {"text":"line 1\\nline 2\\r\\n\\nevent: done"}\n\n');
    expect(out.split('\n')).toHaveLength(4);
    expect(JSON.parse(out.split('\n')[1]?.slice('data: '.length) ?? '')).toEqual({ text: 'line 1\nline 2\r\n\nevent: done' });
  });
});

describe('HEARTBEAT', () => {
  it('is a comment line: a parser of the stream skips it', () => {
    expect(HEARTBEAT.startsWith(':')).toBe(true);
    expect(HEARTBEAT.endsWith('\n\n')).toBe(true);
  });
});
