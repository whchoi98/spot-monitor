import type { ChatEvent } from '@spot-monitor/shared';

// The answer of POST /api/chat on the wire: server-sent events over one response.

/** A comment line. A proxy or a browser that sees no bytes for a while closes the connection; a reader skips the line. */
export const HEARTBEAT = ': hb\n\n';

/**
 * One event as the stream carries it: its name, then its fields as JSON on one `data:` line.
 * JSON writes a line break inside a text as two characters, so a text never ends the line.
 */
export function encodeEvent(e: ChatEvent): string {
  const { event, ...data } = e;
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}
